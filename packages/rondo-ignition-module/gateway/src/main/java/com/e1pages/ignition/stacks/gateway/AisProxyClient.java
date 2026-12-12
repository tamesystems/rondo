package com.e1pages.ignition.stacks.gateway;

import com.e1pages.ignition.stacks.common.ConnectionProfileConfig;
import com.inductiveautomation.ignition.common.gson.Gson;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Objects;
import java.util.Optional;

/**
 * Gateway-side Java 17 {@link HttpClient} proxy to JD Edwards EnterpriseOne AIS REST endpoints.
 * Enforces HTTPS, orchestration allowlists, strict byte ceilings, full I/O deadlines, HTTP 444
 * invalidation, OutcomeUnknown semantics on 5xx/timeouts, and durable checkpoint-before-dispatch.
 */
public final class AisProxyClient {

  private static final Gson GSON = new Gson();

  public interface SecretResolver {
    Optional<String> resolveSecret(String providerName, String secretName);
  }

  public record CallerAuth(
      String sessionId, String userId, String oidcBearerToken, String environment, String role) {}

  public record ProxyReply(int statusCode, String bodyJson, boolean outcomeUnknown) {}

  public static final class AisSessionExpiredException extends RuntimeException {
    private final int statusCode;

    public AisSessionExpiredException(String message, int statusCode) {
      super(message);
      this.statusCode = statusCode;
    }

    public int statusCode() {
      return statusCode;
    }
  }

  public static final class OutcomeUnknownException extends RuntimeException {
    public OutcomeUnknownException(String message, Throwable cause) {
      super(message, cause);
    }

    public OutcomeUnknownException(String message) {
      super(message);
    }
  }

  private final HttpClient httpClient;
  private final AisSessionVault sessionVault;
  private final CheckpointStore checkpointStore;
  private final SecretResolver secretResolver;

  public AisProxyClient(
      AisSessionVault sessionVault,
      CheckpointStore checkpointStore,
      SecretResolver secretResolver) {
    this(
        HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(10))
            .followRedirects(HttpClient.Redirect.NEVER)
            .build(),
        sessionVault,
        checkpointStore,
        secretResolver);
  }

  public AisProxyClient(
      HttpClient httpClient,
      AisSessionVault sessionVault,
      CheckpointStore checkpointStore,
      SecretResolver secretResolver) {
    this.httpClient = Objects.requireNonNull(httpClient, "httpClient is required");
    this.sessionVault = Objects.requireNonNull(sessionVault, "sessionVault is required");
    this.checkpointStore = checkpointStore;
    this.secretResolver =
        secretResolver != null ? secretResolver : (provider, name) -> Optional.empty();
  }

  /**
   * Invokes a JDE AIS orchestration ({@code /jderest/orchestrator/{name}} — auto v2/v3). When
   * {@code checkpointKey} is provided, persists an {@code in-flight} SQLite checkpoint BEFORE
   * dispatching the HTTP call and updates it to {@code settled} or {@code unknown} upon
   * completion—even if the requesting browser disconnects mid-flight.
   */
  public ProxyReply invokeOrchestration(
      ConnectionProfileConfig profile,
      CallerAuth caller,
      String stationKey,
      String orchestrationName,
      JsonObject payload,
      String checkpointKey) {
    if (!profile.isOrchestrationAllowed(orchestrationName)) {
      throw new IllegalArgumentException(
          "Orchestration '" + orchestrationName + "' is not permitted by profile '" + profile.profileId() + "'.");
    }
    String encodedName = URLEncoder.encode(orchestrationName.trim(), StandardCharsets.UTF_8);
    String url = profile.baseUrl() + "/jderest/orchestrator/" + encodedName;
    JsonObject outgoing = payload != null ? payload.deepCopy() : new JsonObject();
    attachAuthToPayloadIfToken(profile, caller, outgoing);
    return executeWithCheckpoint(
        profile, caller, stationKey, checkpointKey, orchestrationName, url, outgoing);
  }

  /** Invokes a JDE AIS v2/v3 service path (matching Phase 18 live-JDE REST URL mappings). */
  public ProxyReply invokeService(
      ConnectionProfileConfig profile,
      CallerAuth caller,
      String stationKey,
      String servicePath,
      JsonObject payload,
      String version,
      String checkpointKey) {
    String url = resolveServiceUrl(profile.baseUrl(), servicePath, version);
    JsonObject outgoing = payload != null ? payload.deepCopy() : new JsonObject();
    attachAuthToPayloadIfToken(profile, caller, outgoing);
    return executeWithCheckpoint(
        profile, caller, stationKey, checkpointKey, normalizeServicePath(servicePath), url, outgoing);
  }

  /** Maps JAS `.ais` service paths to verified EnterpriseOne 9.2.26+ AIS REST URLs. */
  public static String resolveServiceUrl(String baseUrl, String servicePath, String version) {
    String normalized = normalizeServicePath(servicePath);
    String stripped = normalized.endsWith(".ais") ? normalized.substring(0, normalized.length() - 4) : normalized;
    if ("/discover".equalsIgnoreCase(stripped)) {
      return baseUrl + "/jderest/discover";
    }
    if ("/capabilities".equalsIgnoreCase(stripped) || "/defaultconfig".equalsIgnoreCase(stripped)) {
      return baseUrl + "/jderest/v2/defaultconfig";
    }
    if ("/notifications".equalsIgnoreCase(stripped) || "/notification/discover".equalsIgnoreCase(stripped)) {
      return baseUrl + "/jderest/v2/notification/discover";
    }
    if ("/report/status".equalsIgnoreCase(stripped)) {
      return baseUrl + "/jderest/v2/report/status";
    }
    String apiVersion = (version != null && !version.isBlank()) ? version.trim() : "v2";
    return baseUrl + "/jderest/" + apiVersion + stripped;
  }

  /** Exchanges operator credentials at {@code /jderest/v2/tokenrequest} and caches token in Gateway RAM only. */
  public AisSessionVault.SessionToken reauthenticate(
      ConnectionProfileConfig profile,
      String sessionId,
      String username,
      String password,
      String environment,
      String role) {
    if (username == null || username.isBlank() || password == null || password.isEmpty()) {
      throw new IllegalArgumentException("Username and password are required.");
    }
    JsonObject body = new JsonObject();
    body.addProperty("username", username.trim());
    body.addProperty("password", password);
    body.addProperty("deviceName", "E1StacksIgnition");
    if (environment != null && !environment.isBlank()) {
      body.addProperty("environment", environment.trim());
    }
    if (role != null && !role.isBlank()) {
      body.addProperty("role", role.trim());
    }
    String url = profile.baseUrl() + "/jderest/v2/tokenrequest";
    ProxyReply reply = sendRawJsonPost(profile, null, url, body.toString(), "tokenrequest");
    if (reply.statusCode() == 401 || reply.statusCode() == 403 || reply.statusCode() == 444) {
      throw new AisSessionExpiredException("JD Edwards rejected the supplied credentials.", reply.statusCode());
    }
    if (reply.statusCode() >= 400) {
      throw new OutcomeUnknownException("AIS tokenrequest failed with HTTP " + reply.statusCode());
    }
    JsonObject parsed = parseJsonObject(reply.bodyJson());
    JsonObject userInfo =
        parsed.has("userInfo") && parsed.get("userInfo").isJsonObject()
            ? parsed.getAsJsonObject("userInfo")
            : new JsonObject();
    String token = readString(userInfo, "token");
    if (token.isEmpty()) {
      throw new AisSessionExpiredException("AIS tokenrequest succeeded without returning a token.", 401);
    }
    String resolvedUser = readString(parsed, "username");
    if (resolvedUser.isEmpty()) {
      resolvedUser = username.trim();
    }
    String resolvedEnv = readString(parsed, "environment");
    if (resolvedEnv.isEmpty() && environment != null) {
      resolvedEnv = environment.trim();
    }
    String resolvedRole = readString(parsed, "role");
    if (resolvedRole.isEmpty() && role != null) {
      resolvedRole = role.trim();
    }
    AisSessionVault.SessionToken sessionToken =
        new AisSessionVault.SessionToken(token, resolvedUser, resolvedEnv, resolvedRole, Instant.now());
    sessionVault.put(sessionId, profile.profileId(), sessionToken);
    return sessionToken;
  }

  /** Probes {@code /jderest/v2/defaultconfig} to verify Gateway-to-AIS connectivity. */
  public boolean probeReachable(ConnectionProfileConfig profile) {
    try {
      HttpRequest req =
          HttpRequest.newBuilder(URI.create(profile.baseUrl() + "/jderest/v2/defaultconfig"))
              .timeout(Duration.ofMillis(Math.min(profile.timeoutMs(), 5_000)))
              .header("Accept", "application/json")
              .GET()
              .build();
      HttpResponse<InputStream> res =
          httpClient.send(req, HttpResponse.BodyHandlers.ofInputStream());
      try (InputStream in = res.body()) {
        readBoundedBytes(in, Math.min(profile.maxResponseBytes(), 256 * 1024));
      }
      return res.statusCode() >= 200 && res.statusCode() < 500;
    } catch (Exception ex) {
      return false;
    }
  }

  private ProxyReply executeWithCheckpoint(
      ConnectionProfileConfig profile,
      CallerAuth caller,
      String stationKey,
      String checkpointKey,
      String operationLabel,
      String url,
      JsonObject outgoing) {
    boolean trackCheckpoint =
        checkpointStore != null
            && stationKey != null
            && !stationKey.isBlank()
            && checkpointKey != null
            && !checkpointKey.isBlank();
    if (trackCheckpoint) {
      persistCheckpointStatus(stationKey, checkpointKey, operationLabel, "in-flight", null);
    }
    try {
      ProxyReply reply = sendRawJsonPost(profile, caller, url, GSON.toJson(outgoing), operationLabel);
      if (reply.statusCode() == 444 || reply.statusCode() == 401) {
        if (caller != null) {
          sessionVault.invalidate(caller.sessionId(), profile.profileId());
        }
        if (trackCheckpoint) {
          persistCheckpointStatus(stationKey, checkpointKey, operationLabel, "session-expired", null);
        }
        throw new AisSessionExpiredException(
            "JD Edwards AIS session expired (HTTP " + reply.statusCode() + ").", reply.statusCode());
      }
      if (reply.statusCode() >= 500) {
        if (trackCheckpoint) {
          persistCheckpointStatus(
              stationKey, checkpointKey, operationLabel, "unknown", "HTTP " + reply.statusCode());
        }
        throw new OutcomeUnknownException(
            "JD Edwards AIS returned HTTP "
                + reply.statusCode()
                + " for "
                + operationLabel
                + "; verify in JD Edwards before retrying.");
      }
      if (trackCheckpoint) {
        persistCheckpointStatus(stationKey, checkpointKey, operationLabel, "settled", reply.bodyJson());
      }
      return reply;
    } catch (OutcomeUnknownException ex) {
      if (trackCheckpoint) {
        persistCheckpointStatus(stationKey, checkpointKey, operationLabel, "unknown", ex.getMessage());
      }
      throw ex;
    }
  }

  private ProxyReply sendRawJsonPost(
      ConnectionProfileConfig profile,
      CallerAuth caller,
      String url,
      String bodyJson,
      String label) {
    HttpRequest.Builder builder =
        HttpRequest.newBuilder(URI.create(url))
            .timeout(Duration.ofMillis(profile.timeoutMs()))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(bodyJson, StandardCharsets.UTF_8));
    attachHttpAuthHeader(profile, caller, builder);
    try {
      HttpResponse<InputStream> response =
          httpClient.send(builder.build(), HttpResponse.BodyHandlers.ofInputStream());
      byte[] bytes;
      try (InputStream bodyStream = response.body()) {
        bytes = readBoundedBytes(bodyStream, profile.maxResponseBytes());
      }
      String text = new String(bytes, StandardCharsets.UTF_8);
      return new ProxyReply(response.statusCode(), text.isBlank() ? "{}" : text, response.statusCode() >= 500);
    } catch (OutcomeUnknownException ex) {
      throw ex;
    } catch (InterruptedException ex) {
      Thread.currentThread().interrupt();
      throw new OutcomeUnknownException(
          "Interrupted waiting for JD Edwards AIS response for " + label + ".", ex);
    } catch (IOException ex) {
      throw new OutcomeUnknownException(
          "Could not confirm JD Edwards AIS reply for " + label + " (" + ex.getMessage() + ").", ex);
    }
  }

  private void attachAuthToPayloadIfToken(
      ConnectionProfileConfig profile, CallerAuth caller, JsonObject payload) {
    if (profile.authMode() != ConnectionProfileConfig.AuthMode.TOKEN || caller == null) {
      return;
    }
    sessionVault
        .get(caller.sessionId(), profile.profileId())
        .ifPresent(token -> payload.addProperty("token", token.token()));
  }

  private void attachHttpAuthHeader(
      ConnectionProfileConfig profile, CallerAuth caller, HttpRequest.Builder builder) {
    if (caller == null) {
      return;
    }
    switch (profile.authMode()) {
      case OIDC -> {
        if (caller.oidcBearerToken() != null && !caller.oidcBearerToken().isBlank()) {
          builder.header("Authorization", "Bearer " + caller.oidcBearerToken().trim());
        }
      }
      case TOKEN -> sessionVault
          .get(caller.sessionId(), profile.profileId())
          .ifPresent(token -> builder.header("jde-AIS-Auth", token.token()));
      case SERVICE_ACCOUNT -> secretResolver
          .resolveSecret(profile.secretProvider(), profile.secretName())
          .ifPresent(
              secret -> {
                String encoded =
                    Base64.getEncoder().encodeToString(secret.getBytes(StandardCharsets.UTF_8));
                builder.header("Authorization", "Basic " + encoded);
              });
    }
  }

  private void persistCheckpointStatus(
      String stationKey,
      String checkpointKey,
      String operationLabel,
      String status,
      String detail) {
    JsonObject record = new JsonObject();
    record.addProperty("status", status);
    record.addProperty("operation", operationLabel);
    record.addProperty("updatedAt", Instant.now().toString());
    if (detail != null) {
      record.addProperty("detail", detail);
    }
    checkpointStore.putCheckpoint(stationKey, checkpointKey, GSON.toJson(record));
  }

  private static byte[] readBoundedBytes(InputStream in, int maxBytes) throws IOException {
    if (in == null) {
      return new byte[0];
    }
    byte[] buf = new byte[8192];
    java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
    int total = 0;
    int read;
    while ((read = in.read(buf)) != -1) {
      total += read;
      if (total > maxBytes) {
        throw new OutcomeUnknownException(
            "JD Edwards AIS response exceeded maxResponseBytes (" + maxBytes + ").");
      }
      out.write(buf, 0, read);
    }
    return out.toByteArray();
  }

  private static String normalizeServicePath(String raw) {
    if (raw == null || raw.isBlank()) {
      throw new IllegalArgumentException("AIS service path is required.");
    }
    String clean = raw.trim();
    if (clean.contains("..")) {
      throw new IllegalArgumentException("Invalid AIS service path: " + clean);
    }
    return clean.startsWith("/") ? clean : "/" + clean;
  }

  private static JsonObject parseJsonObject(String text) {
    JsonElement elem = JsonParser.parseString(text);
    return elem != null && elem.isJsonObject() ? elem.getAsJsonObject() : new JsonObject();
  }

  private static String readString(JsonObject obj, String key) {
    if (obj == null || !obj.has(key) || obj.get(key).isJsonNull()) {
      return "";
    }
    return obj.get(key).getAsString().trim();
  }
}
