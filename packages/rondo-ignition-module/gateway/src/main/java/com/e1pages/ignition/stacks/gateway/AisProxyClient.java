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
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Gateway-side Java 17 {@link HttpClient} proxy to JD Edwards EnterpriseOne AIS REST endpoints.
 * Enforces HTTPS, orchestration allowlists, strict byte ceilings, full I/O deadlines, HTTP 444
 * invalidation, and fail-closed {@link OutcomeUnknownException} semantics on 5xx/timeouts.
 * Durable mutation checkpoints are owned exclusively by the Gateway JournalStore endpoints
 * ({@code /checkpoints/:station/:key}), never scribbled as untyped side-writes from the proxy.
 */
public final class AisProxyClient {

  private static final Gson GSON = new Gson();
  private static final Pattern VALID_API_VERSION = Pattern.compile("^v[1-9]\\d*$");
  private static final Pattern VALID_SERVICE_PATH =
      Pattern.compile("^/[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$");
  private static final Set<String> ALLOWED_VERSIONED_SERVICE_PATHS =
      Set.of(
          "/dataservice",
          "/dataservice/next",
          "/jargon",
          "/jargonservice",
          "/file/list",
          "/file/gettext",
          "/file/download",
          "/file/addtext",
          "/file/upload",
          "/report/execute",
          "/report/download",
          "/watchlist",
          "/widget",
          "/widget/discover",
          "/widget/discovery",
          "/widget/execute",
          "/udc",
          "/formservice",
          "/appstack");

  public sealed interface ResolvedUpstreamRoute
      permits ResolvedServiceRoute, ResolvedOrchestrationRoute {
    String url();

    String operationLabel();
  }

  public record ResolvedServiceRoute(
      String normalizedServicePath, String canonicalPath, String apiVersion, String url)
      implements ResolvedUpstreamRoute {
    @Override
    public String operationLabel() {
      return normalizedServicePath;
    }
  }

  public record ResolvedOrchestrationRoute(String orchestrationName, String url)
      implements ResolvedUpstreamRoute {
    @Override
    public String operationLabel() {
      return orchestrationName;
    }
  }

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
    this.secretResolver =
        secretResolver != null ? secretResolver : (provider, name) -> Optional.empty();
  }

  /**
   * Invokes a JDE AIS orchestration ({@code /jderest/orchestrator/{name}} — auto v2/v3).
   */
  public ProxyReply invokeOrchestration(
      ConnectionProfileConfig profile,
      CallerAuth caller,
      String stationKey,
      String orchestrationName,
      JsonObject payload) {
    ResolvedOrchestrationRoute route = resolveOrchestrationRoute(profile, orchestrationName);
    return invokeResolved(profile, caller, stationKey, route, payload);
  }

  /** Invokes a JDE AIS v2/v3 service path (matching Phase 18 live-JDE REST URL mappings). */
  public ProxyReply invokeService(
      ConnectionProfileConfig profile,
      CallerAuth caller,
      String stationKey,
      String servicePath,
      JsonObject payload,
      String version) {
    ResolvedServiceRoute route = resolveServiceRoute(profile.baseUrl(), servicePath, version);
    return invokeResolved(profile, caller, stationKey, route, payload);
  }

  /** Invokes an already-validated and resolved upstream AIS route. */
  public ProxyReply invokeResolved(
      ConnectionProfileConfig profile,
      CallerAuth caller,
      String stationKey,
      ResolvedUpstreamRoute route,
      JsonObject payload) {
    Objects.requireNonNull(route, "route is required");
    JsonObject outgoing = payload != null ? payload.deepCopy() : new JsonObject();
    attachAuthToPayloadIfToken(profile, caller, outgoing);
    return executeProxyRequest(profile, caller, route.operationLabel(), route.url(), outgoing);
  }

  /**
   * Forwards a multipart/form-data orchestration file request ({@code /ais/invoke-files}) to the
   * validated upstream AIS orchestration URL, preserving exact Content-Type boundary and auth
   * headers while applying full byte-cap, timeout, 444, and 5xx OutcomeUnknown semantics.
   */
  public ProxyReply invokeResolvedMultipart(
      ConnectionProfileConfig profile,
      CallerAuth caller,
      ResolvedOrchestrationRoute route,
      String contentType,
      byte[] bodyBytes) {
    Objects.requireNonNull(route, "route is required");
    if (contentType == null || !contentType.toLowerCase().startsWith("multipart/form-data")) {
      throw new IllegalArgumentException(
          "Multipart file invoke requires a multipart/form-data Content-Type header.");
    }
    byte[] payloadBytes = bodyBytes != null ? bodyBytes : new byte[0];
    if (payloadBytes.length > profile.maxResponseBytes()) {
      throw new IllegalArgumentException(
          "Multipart upload exceeded profile maxResponseBytes (" + profile.maxResponseBytes() + ").");
    }
    HttpRequest.Builder builder =
        HttpRequest.newBuilder(URI.create(route.url()))
            .timeout(Duration.ofMillis(profile.timeoutMs()))
            .header("Content-Type", contentType)
            .header("Accept", "application/json")
            .POST(HttpRequest.BodyPublishers.ofByteArray(payloadBytes));
    attachHttpAuthHeader(profile, caller, builder);
    ProxyReply reply;
    try {
      HttpResponse<InputStream> response =
          httpClient.send(builder.build(), HttpResponse.BodyHandlers.ofInputStream());
      byte[] bytes;
      try (InputStream bodyStream = response.body()) {
        bytes = readBoundedBytes(bodyStream, profile.maxResponseBytes());
      }
      String text = new String(bytes, StandardCharsets.UTF_8);
      reply = new ProxyReply(response.statusCode(), text.isBlank() ? "{}" : text, response.statusCode() >= 500);
    } catch (OutcomeUnknownException ex) {
      throw ex;
    } catch (InterruptedException ex) {
      Thread.currentThread().interrupt();
      throw new OutcomeUnknownException(
          "Interrupted waiting for JD Edwards AIS file response for " + route.operationLabel() + ".", ex);
    } catch (IOException ex) {
      throw new OutcomeUnknownException(
          "Could not confirm JD Edwards AIS file reply for "
              + route.operationLabel()
              + " ("
              + ex.getMessage()
              + ").",
          ex);
    }
    if (reply.statusCode() == 444 || reply.statusCode() == 401) {
      if (caller != null) {
        sessionVault.invalidate(caller.sessionId(), profile.profileId());
      }
      throw new AisSessionExpiredException(
          "JD Edwards AIS session expired (HTTP " + reply.statusCode() + ").", reply.statusCode());
    }
    if (reply.statusCode() >= 500) {
      throw new OutcomeUnknownException(
          "JD Edwards AIS returned HTTP "
              + reply.statusCode()
              + " for "
              + route.operationLabel()
              + "; verify in JD Edwards before retrying.");
    }
    return reply;
  }

  /** Validates and resolves an orchestration invocation against profile allowlists. */
  public static ResolvedOrchestrationRoute resolveOrchestrationRoute(
      ConnectionProfileConfig profile, String orchestrationName) {
    if (orchestrationName == null || orchestrationName.isBlank()) {
      throw new IllegalArgumentException("Orchestration name is required.");
    }
    String clean = orchestrationName.trim();
    if (clean.contains("..")
        || clean.indexOf('/') >= 0
        || clean.indexOf('\\') >= 0
        || clean.indexOf('?') >= 0
        || clean.indexOf('#') >= 0
        || clean.indexOf('%') >= 0
        || clean.chars().anyMatch(Character::isWhitespace)) {
      throw new IllegalArgumentException("Invalid orchestration name: " + clean);
    }
    if (!profile.isOrchestrationAllowed(clean)) {
      throw new IllegalArgumentException(
          "Orchestration '"
              + clean
              + "' is not permitted by profile '"
              + profile.profileId()
              + "'.");
    }
    String encodedName = URLEncoder.encode(clean, StandardCharsets.UTF_8);
    String url = profile.baseUrl() + "/jderest/orchestrator/" + encodedName;
    verifyResolvedUriMatchesBase(profile.baseUrl(), url, "/jderest/orchestrator/");
    return new ResolvedOrchestrationRoute(clean, url);
  }

  /**
   * Validates and resolves a JAS `.ais` service path and API version to a typed upstream AIS REST
   * route BEFORE read-only classification or dispatch admission.
   */
  public static ResolvedServiceRoute resolveServiceRoute(
      String baseUrl, String servicePath, String version) {
    String normalized = normalizeServicePath(servicePath);
    String apiVersion = normalizeApiVersion(version);
    String stripped =
        normalized.toLowerCase().endsWith(".ais")
            ? normalized.substring(0, normalized.length() - 4)
            : normalized;
    String canonicalPath = stripped.toLowerCase();
    String url;
    if ("/discover".equals(canonicalPath)) {
      url = baseUrl + "/jderest/discover";
    } else if ("/capabilities".equals(canonicalPath) || "/defaultconfig".equals(canonicalPath)) {
      url = baseUrl + "/jderest/v2/defaultconfig";
    } else if ("/notifications".equals(canonicalPath)
        || "/notification/discover".equals(canonicalPath)) {
      url = baseUrl + "/jderest/v2/notification/discover";
    } else if ("/report/status".equals(canonicalPath)) {
      url = baseUrl + "/jderest/v2/report/status";
    } else if (ALLOWED_VERSIONED_SERVICE_PATHS.contains(canonicalPath)) {
      url = baseUrl + "/jderest/" + apiVersion + canonicalPath;
    } else {
      throw new IllegalArgumentException("AIS service path '" + normalized + "' is not permitted.");
    }
    verifyResolvedUriMatchesBase(baseUrl, url, "/jderest/");
    return new ResolvedServiceRoute(normalized, canonicalPath, apiVersion, url);
  }

  /** Maps JAS `.ais` service paths to verified EnterpriseOne 9.2.26+ AIS REST URLs. */
  public static String resolveServiceUrl(String baseUrl, String servicePath, String version) {
    return resolveServiceRoute(baseUrl, servicePath, version).url();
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
    if (resolvedRole.isEmpty()) {
      resolvedRole = readString(userInfo, "role");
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

  private ProxyReply executeProxyRequest(
      ConnectionProfileConfig profile,
      CallerAuth caller,
      String operationLabel,
      String url,
      JsonObject outgoing) {
    ProxyReply reply = sendRawJsonPost(profile, caller, url, GSON.toJson(outgoing), operationLabel);
    if (reply.statusCode() == 444 || reply.statusCode() == 401) {
      if (caller != null) {
        sessionVault.invalidate(caller.sessionId(), profile.profileId());
      }
      throw new AisSessionExpiredException(
          "JD Edwards AIS session expired (HTTP " + reply.statusCode() + ").", reply.statusCode());
    }
    if (reply.statusCode() >= 500) {
      throw new OutcomeUnknownException(
          "JD Edwards AIS returned HTTP "
              + reply.statusCode()
              + " for "
              + operationLabel
              + "; verify in JD Edwards before retrying.");
    }
    return reply;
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

  private static String normalizeApiVersion(String raw) {
    if (raw == null || raw.isBlank()) {
      return "v2";
    }
    String clean = raw.trim();
    if (!VALID_API_VERSION.matcher(clean).matches()) {
      throw new IllegalArgumentException("Invalid AIS API version: " + clean);
    }
    return clean;
  }

  private static String normalizeServicePath(String raw) {
    if (raw == null || raw.isBlank()) {
      throw new IllegalArgumentException("AIS service path is required.");
    }
    String clean = raw.trim();
    String withSlash = clean.startsWith("/") ? clean : "/" + clean;
    if (!VALID_SERVICE_PATH.matcher(withSlash).matches()) {
      throw new IllegalArgumentException("Invalid AIS service path: " + clean);
    }
    for (String segment : withSlash.substring(1).split("/")) {
      if (".".equals(segment) || "..".equals(segment)) {
        throw new IllegalArgumentException("Invalid AIS service path: " + clean);
      }
    }
    return withSlash;
  }

  private static void verifyResolvedUriMatchesBase(
      String baseUrl, String resolvedUrl, String requiredPathPrefix) {
    URI baseUri = URI.create(baseUrl);
    URI resolvedUri = URI.create(resolvedUrl);
    if (!Objects.equals(baseUri.getScheme(), resolvedUri.getScheme())
        || !Objects.equals(baseUri.getHost(), resolvedUri.getHost())
        || baseUri.getPort() != resolvedUri.getPort()
        || resolvedUri.getRawQuery() != null
        || resolvedUri.getRawFragment() != null) {
      throw new IllegalArgumentException("Resolved AIS URI escaped configured base URL.");
    }
    String basePath = baseUri.getRawPath() != null ? baseUri.getRawPath() : "";
    String expectedPrefix = basePath + requiredPathPrefix;
    String actualPath = resolvedUri.getRawPath() != null ? resolvedUri.getRawPath() : "";
    if (!actualPath.startsWith(expectedPrefix)) {
      throw new IllegalArgumentException("Resolved AIS URI path is outside allowed prefix.");
    }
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
