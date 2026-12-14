package com.e1pages.ignition.stacks.gateway;

import com.e1pages.ignition.stacks.common.ConnectionProfileConfig;
import com.inductiveautomation.ignition.common.gson.Gson;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import java.util.Objects;
import java.util.Optional;

/**
 * Pure HTTP route controller for {@code /data/e1-stacks/*}. Enforces authenticated sessions,
 * {@code X-CSRF-Token} verification, and server-bound lease fencing tokens on state-changing
 * endpoints before delegating to {@link AisProxyClient} and {@link CheckpointStore}.
 */
public final class E1StacksRouteCore {

  private static final Gson GSON = new Gson();
  private static final String SESSION_OWNER_SEP = "::";

  public record HttpReq(
      String method,
      String profileHeader,
      String stationHeader,
      String csrfHeader,
      String expectedCsrfToken,
      boolean authenticated,
      AisProxyClient.CallerAuth caller,
      String bodyJson,
      String lockNameHeader,
      String lockFenceHeader,
      String lockOwnerHeader) {

    public HttpReq(
        String method,
        String profileHeader,
        String stationHeader,
        String csrfHeader,
        String expectedCsrfToken,
        boolean authenticated,
        AisProxyClient.CallerAuth caller,
        String bodyJson) {
      this(
          method,
          profileHeader,
          stationHeader,
          csrfHeader,
          expectedCsrfToken,
          authenticated,
          caller,
          bodyJson,
          "",
          "",
          "");
    }
  }

  public record HttpRes(int statusCode, String bodyJson) {
    public static HttpRes ok(String bodyJson) {
      return new HttpRes(200, bodyJson);
    }

    public static HttpRes json(int status, JsonObject payload) {
      return new HttpRes(status, GSON.toJson(payload));
    }

    public static HttpRes error(int status, String code, String message) {
      JsonObject err = new JsonObject();
      err.addProperty("error", code);
      err.addProperty("message", message);
      return json(status, err);
    }
  }

  private record ParsedLeaseFence(
      boolean requested, String lockName, String ownerId, String fenceToken) {}

  private final ProfileRegistry profileRegistry;
  private final AisProxyClient aisProxyClient;
  private final CheckpointStore checkpointStore;
  private final String gatewayVersion;

  public E1StacksRouteCore(
      ProfileRegistry profileRegistry,
      AisProxyClient aisProxyClient,
      CheckpointStore checkpointStore,
      String gatewayVersion) {
    this.profileRegistry = Objects.requireNonNull(profileRegistry, "profileRegistry is required");
    this.aisProxyClient = Objects.requireNonNull(aisProxyClient, "aisProxyClient is required");
    this.checkpointStore = Objects.requireNonNull(checkpointStore, "checkpointStore is required");
    this.gatewayVersion = gatewayVersion != null ? gatewayVersion : "8.3";
  }

  public HttpRes handleInvoke(HttpReq req) {
    HttpRes guard = enforceSessionAndCsrf(req, true);
    if (guard != null) {
      return guard;
    }
    JsonObject body = parseObject(req.bodyJson());
    String profileId = pickFirstNonBlank(readString(body, "connectionProfile"), req.profileHeader());
    Optional<ConnectionProfileConfig> profileOpt = profileRegistry.find(profileId);
    if (profileOpt.isEmpty()) {
      return HttpRes.error(
          404, "PROFILE_NOT_FOUND", "Unknown JDE AIS connection profile: " + profileId);
    }
    ConnectionProfileConfig profile = profileOpt.get();
    String stationKey = pickFirstNonBlank(readString(body, "stationKey"), req.stationHeader());
    ParsedLeaseFence fence = readLeaseFence(req, body);
    if (fence.requested()) {
      String boundOwner = resolveSessionBoundOwner(req.caller().sessionId(), fence.ownerId());
      if (stationKey.isEmpty()
          || fence.lockName().isEmpty()
          || fence.fenceToken().isEmpty()
          || boundOwner == null
          || !checkpointStore.isLockHeldByFence(
              stationKey, fence.lockName(), boundOwner, fence.fenceToken())) {
        return HttpRes.error(
            409,
            "LOCK_LOST",
            "Station lock '"
                + fence.lockName()
                + "' is no longer held by this session; dispatch aborted.");
      }
    }
    String kind = readString(body, "kind");
    JsonObject payload =
        body.has("payload") && body.get("payload").isJsonObject()
            ? body.getAsJsonObject("payload")
            : new JsonObject();
    try {
      AisProxyClient.ProxyReply reply;
      if ("service".equalsIgnoreCase(kind)) {
        String service = readString(body, "service");
        String version = readString(body, "version");
        reply =
            aisProxyClient.invokeService(
                profile, req.caller(), stationKey, service, payload, version);
      } else {
        String name = readString(body, "name");
        reply =
            aisProxyClient.invokeOrchestration(profile, req.caller(), stationKey, name, payload);
      }
      return new HttpRes(reply.statusCode(), reply.bodyJson());
    } catch (AisProxyClient.AisSessionExpiredException ex) {
      return HttpRes.error(444, "SESSION_EXPIRED", ex.getMessage());
    } catch (AisProxyClient.OutcomeUnknownException ex) {
      JsonObject out = new JsonObject();
      out.addProperty("error", "OUTCOME_UNKNOWN");
      out.addProperty("outcome", "unknown");
      out.addProperty("message", ex.getMessage());
      return HttpRes.json(502, out);
    } catch (IllegalArgumentException ex) {
      return HttpRes.error(400, "BAD_REQUEST", ex.getMessage());
    }
  }

  public HttpRes handleReauth(HttpReq req) {
    HttpRes guard = enforceSessionAndCsrf(req, true);
    if (guard != null) {
      return guard;
    }
    JsonObject body = parseObject(req.bodyJson());
    String profileId = pickFirstNonBlank(readString(body, "connectionProfile"), req.profileHeader());
    Optional<ConnectionProfileConfig> profileOpt = profileRegistry.find(profileId);
    if (profileOpt.isEmpty()) {
      return HttpRes.error(
          404, "PROFILE_NOT_FOUND", "Unknown JDE AIS connection profile: " + profileId);
    }
    try {
      AisSessionVault.SessionToken token =
          aisProxyClient.reauthenticate(
              profileOpt.get(),
              req.caller().sessionId(),
              readString(body, "username"),
              readString(body, "password"),
              readString(body, "environment"),
              readString(body, "role"));
      JsonObject out = new JsonObject();
      out.addProperty("userId", token.userId());
      out.addProperty("environment", token.environment());
      out.addProperty("role", token.role());
      return HttpRes.json(200, out);
    } catch (AisProxyClient.AisSessionExpiredException ex) {
      return HttpRes.error(401, "AUTH_FAILED", ex.getMessage());
    } catch (AisProxyClient.OutcomeUnknownException ex) {
      return HttpRes.error(502, "OUTCOME_UNKNOWN", ex.getMessage());
    } catch (IllegalArgumentException ex) {
      return HttpRes.error(400, "BAD_REQUEST", ex.getMessage());
    }
  }

  public HttpRes handleGetCheckpoint(HttpReq req, String stationKey, String storageKey) {
    HttpRes guard = enforceSessionAndCsrf(req, false);
    if (guard != null) {
      return guard;
    }
    Optional<String> found = checkpointStore.getCheckpoint(stationKey, storageKey);
    if (found.isEmpty()) {
      return HttpRes.error(404, "NOT_FOUND", "Checkpoint not found.");
    }
    JsonObject out = new JsonObject();
    out.addProperty("value", found.get());
    return HttpRes.json(200, out);
  }

  public HttpRes handlePutCheckpoint(HttpReq req, String stationKey, String storageKey) {
    HttpRes guard = enforceSessionAndCsrf(req, true);
    if (guard != null) {
      return guard;
    }
    JsonObject body = parseObject(req.bodyJson());
    if (!body.has("value") || body.get("value").isJsonNull()) {
      return HttpRes.error(
          400, "BAD_REQUEST", "Checkpoint payload requires a string 'value' field.");
    }
    String valueJson = body.get("value").getAsString();
    ParsedLeaseFence fence = readLeaseFence(req, body);
    if (fence.requested()) {
      String boundOwner = resolveSessionBoundOwner(req.caller().sessionId(), fence.ownerId());
      if (fence.lockName().isEmpty()
          || fence.fenceToken().isEmpty()
          || boundOwner == null
          || !checkpointStore.putCheckpointFenced(
              stationKey, storageKey, valueJson, fence.lockName(), boundOwner, fence.fenceToken())) {
        return HttpRes.error(
            409,
            "LOCK_LOST",
            "Station lock '"
                + fence.lockName()
                + "' is no longer held by this session; checkpoint write rejected.");
      }
    } else {
      checkpointStore.putCheckpoint(stationKey, storageKey, valueJson);
    }
    JsonObject out = new JsonObject();
    out.addProperty("ok", true);
    return HttpRes.json(200, out);
  }

  public HttpRes handleDeleteCheckpoint(HttpReq req, String stationKey, String storageKey) {
    HttpRes guard = enforceSessionAndCsrf(req, true);
    if (guard != null) {
      return guard;
    }
    JsonObject body = parseObject(req.bodyJson());
    ParsedLeaseFence fence = readLeaseFence(req, body);
    if (fence.requested()) {
      String boundOwner = resolveSessionBoundOwner(req.caller().sessionId(), fence.ownerId());
      if (fence.lockName().isEmpty()
          || fence.fenceToken().isEmpty()
          || boundOwner == null
          || !checkpointStore.deleteCheckpointFenced(
              stationKey, storageKey, fence.lockName(), boundOwner, fence.fenceToken())) {
        return HttpRes.error(
            409,
            "LOCK_LOST",
            "Station lock '"
                + fence.lockName()
                + "' is no longer held by this session; checkpoint delete rejected.");
      }
    } else {
      checkpointStore.deleteCheckpoint(stationKey, storageKey);
    }
    JsonObject out = new JsonObject();
    out.addProperty("ok", true);
    return HttpRes.json(200, out);
  }

  public HttpRes handleAcquireLock(HttpReq req, String stationKey, String lockName) {
    HttpRes guard = enforceSessionAndCsrf(req, true);
    if (guard != null) {
      return guard;
    }
    JsonObject body = parseObject(req.bodyJson());
    String clientNonce =
        pickFirstNonBlank(readString(body, "clientNonce"), readString(body, "ownerId"));
    String boundOwner = bindSessionOwner(req.caller().sessionId(), clientNonce);
    Optional<CheckpointStore.LockLease> leaseOpt =
        checkpointStore.acquireLockLease(stationKey, lockName, boundOwner);
    if (leaseOpt.isEmpty()) {
      return HttpRes.error(
          409, "LOCKED", "Station lock '" + lockName + "' is held by another session.");
    }
    CheckpointStore.LockLease lease = leaseOpt.get();
    JsonObject out = new JsonObject();
    out.addProperty("acquired", true);
    out.addProperty("lockName", lockName);
    out.addProperty("ownerId", lease.ownerId());
    out.addProperty("fenceToken", lease.fenceToken());
    out.addProperty("expiresAtMs", lease.expiresAtMs());
    return HttpRes.json(200, out);
  }

  public HttpRes handleRenewLock(HttpReq req, String stationKey, String lockName) {
    HttpRes guard = enforceSessionAndCsrf(req, true);
    if (guard != null) {
      return guard;
    }
    JsonObject body = parseObject(req.bodyJson());
    String fenceToken =
        pickFirstNonBlank(
            readString(body, "fenceToken"),
            pickFirstNonBlank(readString(body, "lockFenceToken"), req.lockFenceHeader()));
    String rawOwner = pickFirstNonBlank(readString(body, "ownerId"), req.lockOwnerHeader());
    String boundOwner = resolveSessionBoundOwner(req.caller().sessionId(), rawOwner);
    boolean renewed =
        !fenceToken.isEmpty()
            && boundOwner != null
            && checkpointStore.renewLock(stationKey, lockName, boundOwner, fenceToken);
    if (!renewed) {
      return HttpRes.error(
          409,
          "LOCK_LOST",
          "Station lock '" + lockName + "' expired or is held by another session.");
    }
    JsonObject out = new JsonObject();
    out.addProperty("renewed", true);
    out.addProperty("ownerId", boundOwner);
    out.addProperty("fenceToken", fenceToken);
    return HttpRes.json(200, out);
  }

  public HttpRes handleReleaseLock(HttpReq req, String stationKey, String lockName) {
    return handleReleaseLock(req, stationKey, lockName, "", "");
  }

  public HttpRes handleReleaseLock(
      HttpReq req, String stationKey, String lockName, String queryOwnerId) {
    return handleReleaseLock(req, stationKey, lockName, queryOwnerId, "");
  }

  public HttpRes handleReleaseLock(
      HttpReq req,
      String stationKey,
      String lockName,
      String queryOwnerId,
      String queryFenceToken) {
    HttpRes guard = enforceSessionAndCsrf(req, true);
    if (guard != null) {
      return guard;
    }
    JsonObject body = parseObject(req.bodyJson());
    String rawOwner =
        pickFirstNonBlank(
            queryOwnerId, pickFirstNonBlank(readString(body, "ownerId"), req.lockOwnerHeader()));
    String fenceToken =
        pickFirstNonBlank(
            queryFenceToken,
            pickFirstNonBlank(readString(body, "fenceToken"), req.lockFenceHeader()));
    String boundOwner = resolveSessionBoundOwner(req.caller().sessionId(), rawOwner);
    if (boundOwner != null) {
      if (!fenceToken.isEmpty()) {
        checkpointStore.releaseLock(stationKey, lockName, boundOwner, fenceToken);
      } else {
        checkpointStore.releaseLock(stationKey, lockName, boundOwner);
      }
    }
    JsonObject out = new JsonObject();
    out.addProperty("released", true);
    out.addProperty("ownerId", boundOwner != null ? boundOwner : "");
    return HttpRes.json(200, out);
  }

  public HttpRes handleHealth(HttpReq req, String queryProfile) {
    HttpRes guard = enforceSessionAndCsrf(req, false);
    if (guard != null) {
      return guard;
    }
    String profileId = pickFirstNonBlank(queryProfile, req.profileHeader());
    Optional<ConnectionProfileConfig> profileOpt = profileRegistry.find(profileId);
    boolean sqliteReady = checkpointStore.isReady();
    JsonObject out = new JsonObject();
    out.addProperty("gatewayVersion", gatewayVersion);
    out.addProperty("connectionProfile", profileId.isEmpty() ? "default" : profileId);
    out.addProperty("sqliteReady", sqliteReady);
    if (profileOpt.isEmpty()) {
      out.addProperty("ok", false);
      out.addProperty("aisReachable", false);
      out.addProperty("message", "No JDE AIS connection profile configured.");
      return HttpRes.json(200, out);
    }
    ConnectionProfileConfig profile = profileOpt.get();
    boolean aisReachable = aisProxyClient.probeReachable(profile);
    out.addProperty("ok", sqliteReady && aisReachable);
    out.addProperty("aisReachable", aisReachable);
    out.addProperty("authMode", profile.authMode().wireValue());
    return HttpRes.json(200, out);
  }

  /** Fetches the role-scoped Mode A JDE stack catalog via {@code E1STACKS_ORCH_STACKLIST}. */
  public HttpRes handleCatalog(HttpReq req, String queryProfile, String queryRole) {
    HttpRes guard = enforceSessionAndCsrf(req, false);
    if (guard != null) {
      return guard;
    }
    String profileId = pickFirstNonBlank(queryProfile, req.profileHeader());
    Optional<ConnectionProfileConfig> profileOpt = profileRegistry.find(profileId);
    if (profileOpt.isEmpty()) {
      return HttpRes.error(
          404, "PROFILE_NOT_FOUND", "Unknown JDE AIS connection profile: " + profileId);
    }
    String role = pickFirstNonBlank(queryRole, req.caller().role());
    if (role.isEmpty()) {
      role = "*ALL";
    }
    JsonObject payload = new JsonObject();
    payload.addProperty("ROLE", role);
    ConnectionProfileConfig profile = profileOpt.get();
    String catalogOrch =
        profile.catalogOrchName() != null && !profile.catalogOrchName().isBlank()
            ? profile.catalogOrchName()
            : "E1STACKS_ORCH_STACKLIST";
    try {
      AisProxyClient.ProxyReply reply =
          aisProxyClient.invokeOrchestration(
              profile, req.caller(), "catalog", catalogOrch, payload);
      return new HttpRes(reply.statusCode(), reply.bodyJson());
    } catch (AisProxyClient.AisSessionExpiredException ex) {
      return HttpRes.error(444, "SESSION_EXPIRED", ex.getMessage());
    } catch (AisProxyClient.OutcomeUnknownException ex) {
      return HttpRes.error(502, "OUTCOME_UNKNOWN", ex.getMessage());
    } catch (IllegalArgumentException ex) {
      return HttpRes.error(400, "BAD_REQUEST", ex.getMessage());
    }
  }

  private static ParsedLeaseFence readLeaseFence(HttpReq req, JsonObject body) {
    String lockName = pickFirstNonBlank(readString(body, "lockName"), req.lockNameHeader());
    String fenceToken =
        pickFirstNonBlank(
            readString(body, "lockFenceToken"),
            pickFirstNonBlank(readString(body, "fenceToken"), req.lockFenceHeader()));
    String ownerId = pickFirstNonBlank(readString(body, "lockOwnerId"), req.lockOwnerHeader());
    boolean requested = !lockName.isEmpty() || !fenceToken.isEmpty() || !ownerId.isEmpty();
    return new ParsedLeaseFence(requested, lockName, ownerId, fenceToken);
  }

  /**
   * Binds a client-provided nonce/owner string strictly to the authenticated Perspective session ID
   * so two sessions with identical client labels (for example, {@code frame-2}) can never collide.
   */
  private static String bindSessionOwner(String sessionId, String rawClientNonce) {
    String cleanSession = sessionId != null && !sessionId.isBlank() ? sessionId.trim() : "anonymous";
    String prefix = cleanSession + SESSION_OWNER_SEP;
    String cleanNonce = rawClientNonce != null ? rawClientNonce.trim() : "";
    if (cleanNonce.isEmpty()) {
      return prefix + "session";
    }
    if (cleanNonce.startsWith(prefix) && cleanNonce.length() > prefix.length()) {
      return cleanNonce;
    }
    return prefix + cleanNonce;
  }

  /**
   * Resolves an owner string against the caller's authenticated session ID. Returns {@code null} if
   * the caller supplied an already-bound owner string belonging to a DIFFERENT session.
   */
  private static String resolveSessionBoundOwner(String sessionId, String rawOwner) {
    String cleanSession = sessionId != null && !sessionId.isBlank() ? sessionId.trim() : "anonymous";
    String prefix = cleanSession + SESSION_OWNER_SEP;
    String cleanOwner = rawOwner != null ? rawOwner.trim() : "";
    if (cleanOwner.isEmpty()) {
      return prefix + "session";
    }
    if (cleanOwner.startsWith(prefix)) {
      return cleanOwner;
    }
    if (cleanOwner.contains(SESSION_OWNER_SEP)) {
      // Explicit cross-session owner prefix — reject fail-closed.
      return null;
    }
    return prefix + cleanOwner;
  }

  private static HttpRes enforceSessionAndCsrf(HttpReq req, boolean mutating) {
    if (!req.authenticated() || req.caller() == null) {
      return HttpRes.error(
          401, "UNAUTHENTICATED", "An authenticated Ignition Perspective session is required.");
    }
    if (mutating) {
      String expected = req.expectedCsrfToken();
      String supplied = req.csrfHeader();
      if (expected != null && !expected.isBlank()) {
        if (supplied == null || !expected.equals(supplied.trim())) {
          return HttpRes.error(403, "CSRF_INVALID", "Missing or invalid X-CSRF-Token header.");
        }
      } else if (supplied == null || supplied.isBlank()) {
        return HttpRes.error(403, "CSRF_REQUIRED", "Missing required X-CSRF-Token header.");
      }
    }
    return null;
  }

  private static JsonObject parseObject(String raw) {
    if (raw == null || raw.isBlank()) {
      return new JsonObject();
    }
    try {
      JsonElement elem = JsonParser.parseString(raw);
      return elem != null && elem.isJsonObject() ? elem.getAsJsonObject() : new JsonObject();
    } catch (Exception ex) {
      return new JsonObject();
    }
  }

  private static String readString(JsonObject obj, String key) {
    if (obj == null || !obj.has(key) || obj.get(key).isJsonNull()) {
      return "";
    }
    return obj.get(key).getAsString().trim();
  }

  private static String pickFirstNonBlank(String a, String b) {
    if (a != null && !a.isBlank()) {
      return a.trim();
    }
    return b != null ? b.trim() : "";
  }
}
