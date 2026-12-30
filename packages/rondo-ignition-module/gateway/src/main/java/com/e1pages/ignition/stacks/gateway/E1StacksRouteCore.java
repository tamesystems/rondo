package com.e1pages.ignition.stacks.gateway;

import static com.e1pages.ignition.stacks.gateway.CheckpointStore.SESSION_OWNER_SEP;

import com.e1pages.ignition.stacks.common.ConnectionProfileConfig;
import com.e1pages.ignition.stacks.common.TagAllowlistPolicy;
import com.inductiveautomation.ignition.common.gson.Gson;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Pure HTTP route controller for {@code /data/e1-stacks/*}. Enforces authenticated sessions,
 * {@code X-CSRF-Token} verification, operation-bound server lease fencing, atomic dispatch
 * admission, and server-side revision CAS across checkpoints and durable AIS invocations.
 */
public final class E1StacksRouteCore {

  private static final Gson GSON = new Gson();

  private static final Set<String> READ_ONLY_SERVICE_PATHS =
      Set.of(
          "/dataservice",
          "/dataservice/next",
          "/discover",
          "/capabilities",
          "/defaultconfig",
          "/jargon",
          "/jargonservice",
          "/file/list",
          "/file/gettext",
          "/file/download",
          "/report/status",
          "/report/download",
          "/watchlist",
          "/notifications",
          "/notification/discover",
          "/widget/discover",
          "/widget/discovery",
          "/widget/execute",
          "/udc");

  private static final Set<String> READ_ONLY_FORM_ACTION_COMMANDS =
      Set.of(
          "SetControlValue",
          "SetQBEValue",
          "SetCheckboxValue",
          "SetComboValue",
          "SetRadioButton");

  private static final Set<String> READ_ONLY_FORM_ACTION_KEYS =
      Set.of("command", "controlID", "value");

  private static final Set<String> READ_ONLY_FORMSERVICE_KEYS =
      Set.of(
          "formName",
          "version",
          "formServiceAction",
          "formInputs",
          "returnControlIDs",
          "maxPageSize",
          "findOnEntry",
          "outputType",
          "formServiceDemo",
          "deviceName",
          "aliasNaming",
          "bypassFormServiceEREvent",
          "stopOnWarning",
          "formActions");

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
      String lockOwnerHeader,
      String scopeKeyHeader,
      String attemptIdHeader,
      String revisionHeader,
      String expectedRevisionHeader,
      String perspectiveToken) {

    public HttpReq(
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
        String lockOwnerHeader,
        String scopeKeyHeader,
        String attemptIdHeader,
        String revisionHeader,
        String expectedRevisionHeader) {
      this(
          method,
          profileHeader,
          stationHeader,
          csrfHeader,
          expectedCsrfToken,
          authenticated,
          caller,
          bodyJson,
          lockNameHeader,
          lockFenceHeader,
          lockOwnerHeader,
          scopeKeyHeader,
          attemptIdHeader,
          revisionHeader,
          expectedRevisionHeader,
          "");
    }

    public HttpReq(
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
      this(
          method,
          profileHeader,
          stationHeader,
          csrfHeader,
          expectedCsrfToken,
          authenticated,
          caller,
          bodyJson,
          lockNameHeader,
          lockFenceHeader,
          lockOwnerHeader,
          "",
          "",
          "",
          "");
    }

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
          "",
          "",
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

  private record ParsedOperationFence(
      String lockName,
      String ownerId,
      String fenceToken,
      String scopeKey,
      String attemptId,
      String revision) {
    boolean hasAnyField() {
      return !lockName.isEmpty()
          || !ownerId.isEmpty()
          || !fenceToken.isEmpty()
          || !scopeKey.isEmpty()
          || !attemptId.isEmpty()
          || !revision.isEmpty();
    }
  }

  private final ProfileRegistry profileRegistry;
  private final AisProxyClient aisProxyClient;
  private final CheckpointStore checkpointStore;
  private final String gatewayVersion;
  private final Path trustConfigFile;
  private final TagAllowlistPolicy tagPolicy;
  private final TagQualityReader tagQualityReader;
  private final AisSessionVault sessionVault;

  private static final java.util.Set<String> SUPERVISOR_ROLES =
      java.util.Set.of(
          "SUPERVISOR",
          "PLANT_SUPERVISOR",
          "SHIFT_SUPERVISOR",
          "ADMIN",
          "GATEWAY_ADMIN",
          "E1_ADMIN",
          "CONTROLS_ENG",
          "CONTROLS_ENGINEER");

  @FunctionalInterface
  public interface TagQualityReader {
    Map<String, Object> read(Map<String, String> pathsByKey) throws Exception;
  }

  public E1StacksRouteCore(
      ProfileRegistry profileRegistry,
      AisProxyClient aisProxyClient,
      CheckpointStore checkpointStore,
      String gatewayVersion) {
    this(profileRegistry, aisProxyClient, checkpointStore, gatewayVersion, null);
  }

  public E1StacksRouteCore(
      ProfileRegistry profileRegistry,
      AisProxyClient aisProxyClient,
      CheckpointStore checkpointStore,
      String gatewayVersion,
      Path trustConfigFile) {
    this(
        profileRegistry, aisProxyClient, checkpointStore, gatewayVersion, trustConfigFile,
        new TagAllowlistPolicy(Map.of()), paths -> Map.of());
  }

  public E1StacksRouteCore(
      ProfileRegistry profileRegistry,
      AisProxyClient aisProxyClient,
      CheckpointStore checkpointStore,
      String gatewayVersion,
      Path trustConfigFile,
      TagAllowlistPolicy tagPolicy,
      TagQualityReader tagQualityReader) {
    this(
        profileRegistry,
        aisProxyClient,
        checkpointStore,
        gatewayVersion,
        trustConfigFile,
        tagPolicy,
        tagQualityReader,
        null);
  }

  public E1StacksRouteCore(
      ProfileRegistry profileRegistry,
      AisProxyClient aisProxyClient,
      CheckpointStore checkpointStore,
      String gatewayVersion,
      Path trustConfigFile,
      TagAllowlistPolicy tagPolicy,
      TagQualityReader tagQualityReader,
      AisSessionVault sessionVault) {
    this.tagPolicy = Objects.requireNonNull(tagPolicy);
    this.tagQualityReader = Objects.requireNonNull(tagQualityReader);
    this.profileRegistry = Objects.requireNonNull(profileRegistry, "profileRegistry is required");
    this.aisProxyClient = Objects.requireNonNull(aisProxyClient, "aisProxyClient is required");
    this.checkpointStore = Objects.requireNonNull(checkpointStore, "checkpointStore is required");
    this.gatewayVersion = gatewayVersion != null ? gatewayVersion : "8.3";
    this.trustConfigFile = trustConfigFile;
    this.sessionVault = sessionVault;
  }

  public HttpRes handleTrustConfig(HttpReq req) {
    HttpRes guard = enforceSessionAndCsrf(req, false);
    if (guard != null) {
      return guard;
    }
    if (trustConfigFile == null || !Files.exists(trustConfigFile)) {
      return HttpRes.error(
          404,
          "TRUST_CONFIG_NOT_FOUND",
          "No Gateway trust.json manifest is configured for E1 Stacks.");
    }
    try {
      return new HttpRes(200, Files.readString(trustConfigFile, StandardCharsets.UTF_8));
    } catch (IOException ex) {
      return HttpRes.error(
          500, "TRUST_CONFIG_READ_FAILED", "Could not read Gateway trust.json: " + ex.getMessage());
    }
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
    String kind = readString(body, "kind");
    String mode = readString(body, "mode");
    String service = readString(body, "service");
    String version = readString(body, "version");
    String name = readString(body, "name");
    JsonObject payload =
        body.has("payload") && body.get("payload").isJsonObject()
            ? body.getAsJsonObject("payload")
            : new JsonObject();

    // Validate and resolve the typed upstream route/version BEFORE classifying or admitting it.
    AisProxyClient.ResolvedUpstreamRoute route;
    try {
      if ("service".equalsIgnoreCase(kind)) {
        route = AisProxyClient.resolveServiceRoute(profile.baseUrl(), service, version);
      } else if (kind.isEmpty() || "orchestration".equalsIgnoreCase(kind)) {
        route = AisProxyClient.resolveOrchestrationRoute(profile, name);
      } else {
        return HttpRes.error(400, "BAD_REQUEST", "Unsupported invoke kind: " + kind);
      }
    } catch (IllegalArgumentException ex) {
      return HttpRes.error(400, "BAD_REQUEST", ex.getMessage());
    }

    ParsedOperationFence fence = readOperationFence(req, body);
    boolean readOnlyAllowed = isExplicitReadOnlyInvoke(profile, route, mode, payload, fence);
    if (!readOnlyAllowed) {
      HttpRes stationFenceError = verifyGatewayStationFence(req, stationKey, body);
      if (stationFenceError != null) {
        return stationFenceError;
      }
      HttpRes qualityError = verifyGatewayTagQualityGate(stationKey);
      if (qualityError != null) {
        return qualityError;
      }
    }

    var dispatchReadLock =
        !readOnlyAllowed && !stationKey.isEmpty()
            ? checkpointStore.stationDispatchReadLock(stationKey)
            : null;
    if (dispatchReadLock != null) {
      dispatchReadLock.lock();
    }
    try {
      if (!readOnlyAllowed) {
        HttpRes admissionError =
            admitDurableInvoke(req, stationKey, fence, route.operationLabel(), body);
        if (admissionError != null) {
          return admissionError;
        }
      }
      AisProxyClient.ProxyReply reply =
          aisProxyClient.invokeResolved(profile, req.caller(), stationKey, route, payload);
      if (!readOnlyAllowed) {
        checkpointStore.recordDispatchOutcome(
            stationKey, fence.scopeKey(), fence.attemptId(), fence.revision(), "completed");
      }
      return new HttpRes(reply.statusCode(), reply.bodyJson());
    } catch (AisProxyClient.AisSessionExpiredException ex) {
      if (!readOnlyAllowed) {
        checkpointStore.recordDispatchOutcome(
            stationKey, fence.scopeKey(), fence.attemptId(), fence.revision(), "rejected_auth");
      }
      return HttpRes.error(444, "SESSION_EXPIRED", ex.getMessage());
    } catch (AisProxyClient.OutcomeUnknownException ex) {
      if (!readOnlyAllowed) {
        checkpointStore.recordDispatchOutcome(
            stationKey, fence.scopeKey(), fence.attemptId(), fence.revision(), "uncertain");
      }
      JsonObject out = new JsonObject();
      out.addProperty("error", "OUTCOME_UNKNOWN");
      out.addProperty("outcome", "unknown");
      out.addProperty("message", ex.getMessage());
      return HttpRes.json(502, out);
    } catch (IllegalArgumentException ex) {
      if (!readOnlyAllowed) {
        checkpointStore.recordDispatchOutcome(
            stationKey,
            fence.scopeKey(),
            fence.attemptId(),
            fence.revision(),
            "rejected_bad_request");
      }
      return HttpRes.error(400, "BAD_REQUEST", ex.getMessage());
    } finally {
      if (dispatchReadLock != null) {
        dispatchReadLock.unlock();
      }
    }
  }

  /**
   * Handles {@code POST /data/e1-stacks/ais/invoke-files} multipart orchestration file uploads and
   * downloads with identical session/CSRF, tag-quality, and durable lease-fence enforcement.
   */
  public HttpRes handleInvokeFiles(
      HttpReq req, String requestPartJson, String contentType, byte[] rawMultipartBody) {
    HttpRes guard = enforceSessionAndCsrf(req, true);
    if (guard != null) {
      return guard;
    }
    JsonObject meta = parseObject(requestPartJson);
    String profileId = pickFirstNonBlank(readString(meta, "connectionProfile"), req.profileHeader());
    Optional<ConnectionProfileConfig> profileOpt = profileRegistry.find(profileId);
    if (profileOpt.isEmpty()) {
      return HttpRes.error(
          404, "PROFILE_NOT_FOUND", "Unknown JDE AIS connection profile: " + profileId);
    }
    ConnectionProfileConfig profile = profileOpt.get();
    String stationKey = pickFirstNonBlank(readString(meta, "stationKey"), req.stationHeader());
    String name = readString(meta, "name");
    String mode = readString(meta, "mode");
    boolean isDownload = readOptionalBoolean(meta, "isDownload");
    AisProxyClient.ResolvedOrchestrationRoute route;
    try {
      route = AisProxyClient.resolveOrchestrationRoute(profile, name);
    } catch (IllegalArgumentException ex) {
      return HttpRes.error(400, "BAD_REQUEST", ex.getMessage());
    }
    ParsedOperationFence fence = readOperationFence(req, meta);
    Optional<String> strictSingleRequestJson =
        parseSingleRequestMultipartPart(contentType, rawMultipartBody);
    JsonObject strictMeta = null;
    boolean strictMetaMatches = false;
    if (strictSingleRequestJson.isPresent()) {
      strictMeta = parseObject(strictSingleRequestJson.get());
      ParsedOperationFence strictFence = readOperationFence(req, strictMeta);
      strictMetaMatches =
          strictMeta.equals(meta)
              && !strictFence.hasAnyField()
              && readOptionalBoolean(strictMeta, "isDownload")
              && "read".equalsIgnoreCase(readString(strictMeta, "mode"))
              && name.equals(readString(strictMeta, "name"));
    }
    boolean readOnlyAllowed =
        isDownload
            && !fence.hasAnyField()
            && "read".equalsIgnoreCase(mode)
            && profile.isReadOnlyOrchestration(name)
            && strictMetaMatches;
    if (!readOnlyAllowed) {
      HttpRes stationFenceError = verifyGatewayStationFence(req, stationKey, meta);
      if (stationFenceError != null) {
        return stationFenceError;
      }
      HttpRes qualityError = verifyGatewayTagQualityGate(stationKey);
      if (qualityError != null) {
        return qualityError;
      }
    }
    var dispatchReadLock =
        !readOnlyAllowed && !stationKey.isEmpty()
            ? checkpointStore.stationDispatchReadLock(stationKey)
            : null;
    if (dispatchReadLock != null) {
      dispatchReadLock.lock();
    }
    try {
      if (!readOnlyAllowed) {
        HttpRes admissionError =
            admitDurableInvoke(req, stationKey, fence, route.operationLabel(), meta);
        if (admissionError != null) {
          return admissionError;
        }
      }
      String upstreamContentType = contentType;
      byte[] upstreamMultipartBody = rawMultipartBody;
      if (readOnlyAllowed && strictMeta != null) {
        String canonicalBoundary =
            "----E1GatewayReadOnly" + UUID.randomUUID().toString().replace("-", "");
        String canonicalJson = GSON.toJson(strictMeta);
        upstreamContentType = "multipart/form-data; boundary=" + canonicalBoundary;
        upstreamMultipartBody =
            ("--"
                    + canonicalBoundary
                    + "\r\nContent-Disposition: form-data; name=\"request\"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"
                    + canonicalJson
                    + "\r\n--"
                    + canonicalBoundary
                    + "--\r\n")
                .getBytes(StandardCharsets.UTF_8);
      }
      AisProxyClient.ProxyReply reply =
          aisProxyClient.invokeResolvedMultipart(
              profile, req.caller(), route, upstreamContentType, upstreamMultipartBody);
      if (!readOnlyAllowed) {
        checkpointStore.recordDispatchOutcome(
            stationKey, fence.scopeKey(), fence.attemptId(), fence.revision(), "completed");
      }
      return new HttpRes(reply.statusCode(), reply.bodyJson());
    } catch (AisProxyClient.AisSessionExpiredException ex) {
      if (!readOnlyAllowed) {
        checkpointStore.recordDispatchOutcome(
            stationKey, fence.scopeKey(), fence.attemptId(), fence.revision(), "rejected_auth");
      }
      return HttpRes.error(444, "SESSION_EXPIRED", ex.getMessage());
    } catch (AisProxyClient.OutcomeUnknownException ex) {
      if (!readOnlyAllowed) {
        checkpointStore.recordDispatchOutcome(
            stationKey, fence.scopeKey(), fence.attemptId(), fence.revision(), "uncertain");
      }
      JsonObject out = new JsonObject();
      out.addProperty("error", "OUTCOME_UNKNOWN");
      out.addProperty("outcome", "unknown");
      out.addProperty("message", ex.getMessage());
      return HttpRes.json(502, out);
    } catch (IllegalArgumentException ex) {
      if (!readOnlyAllowed) {
        checkpointStore.recordDispatchOutcome(
            stationKey, fence.scopeKey(), fence.attemptId(), fence.revision(), "rejected_bad_request");
      }
      return HttpRes.error(400, "BAD_REQUEST", ex.getMessage());
    } finally {
      if (dispatchReadLock != null) {
        dispatchReadLock.unlock();
      }
    }
  }

  /** Acquires the Gateway-owned monotonic station fence for the caller's Perspective session. */
  public HttpRes handleAcquireStationFence(HttpReq req, String stationKey) {
    HttpRes guard = enforceSessionAndCsrf(req, true);
    if (guard != null) {
      return guard;
    }
    String cleanStation = pickFirstNonBlank(stationKey, req.stationHeader());
    if (cleanStation.isEmpty()) {
      return HttpRes.error(400, "BAD_REQUEST", "stationKey is required to acquire a station fence.");
    }
    String callerSession =
        req.caller() != null && req.caller().sessionId() != null
            ? req.caller().sessionId().trim()
            : "";
    if (callerSession.isEmpty() || "anonymous".equalsIgnoreCase(callerSession)) {
      return HttpRes.error(
          401,
          "UNAUTHORIZED",
          "Acquiring a station fence requires an authenticated HMI or servlet session identity.");
    }
    String perspectiveToken = req.perspectiveToken() != null ? req.perspectiveToken().trim() : "";
    java.util.function.BooleanSupplier callerStillActive =
        sessionVault != null && !perspectiveToken.isEmpty()
            ? () -> sessionVault.isPerspectiveTokenActive(perspectiveToken, callerSession)
            : null;
    CheckpointStore.StationFenceAcquireResult res =
        checkpointStore.tryAcquireStationFence(cleanStation, callerSession, callerStillActive);
    if (!res.acquired() && "__revoked__".equals(res.conflictSessionId())) {
      return HttpRes.error(
          401,
          "UNAUTHORIZED",
          "Perspective session token was revoked before station fence acquisition.");
    }
    if (!res.acquired()) {
      return HttpRes.error(
          409,
          "STATION_FENCE_HELD",
          "Station '"
              + cleanStation
              + "' is actively held by another HMI session; supervisor force-unlock is required before taking over.");
    }
    CheckpointStore.StationFenceRecord record = res.record();
    JsonObject out = new JsonObject();
    out.addProperty("stationKey", record.stationKey());
    out.addProperty("sessionId", record.activeSessionId());
    out.addProperty("generation", record.generation());
    out.addProperty("updatedAtMs", record.updatedAtMs());
    return HttpRes.json(200, out);
  }

  private static boolean isSupervisorRole(String role) {
    if (role == null || role.isBlank()) {
      return false;
    }
    return SUPERVISOR_ROLES.contains(role.trim().toUpperCase(java.util.Locale.ROOT));
  }

  /** Revokes the active station fence across all sessions and records an immutable audit row. */
  public HttpRes handleForceUnlockStation(HttpReq req, String stationKey) {
    HttpRes guard = enforceSessionAndCsrf(req, true);
    if (guard != null) {
      return guard;
    }
    if (!isSupervisorRole(req.caller().role())) {
      return HttpRes.error(
          403,
          "FORBIDDEN",
          "Force-unlocking an active HMI station requires a supervisor or admin role.");
    }
    String cleanStation = pickFirstNonBlank(stationKey, req.stationHeader());
    if (cleanStation.isEmpty()) {
      return HttpRes.error(400, "BAD_REQUEST", "stationKey is required to force-unlock a station.");
    }
    JsonObject body = parseObject(req.bodyJson());
    String actorId =
        req.caller().userId() != null && !req.caller().userId().isBlank()
            ? req.caller().userId().trim()
            : req.caller().sessionId();
    String reason = readString(body, "reason");
    CheckpointStore.StationForceUnlockAudit audit =
        checkpointStore.forceUnlockStation(cleanStation, actorId, reason);
    JsonObject out = new JsonObject();
    out.addProperty("stationKey", audit.stationKey());
    out.addProperty("actorId", audit.actorId());
    out.addProperty("reason", audit.reason());
    out.addProperty("revokedGeneration", audit.revokedGeneration());
    out.addProperty("nextGeneration", audit.nextGeneration());
    out.addProperty("timestampMs", audit.timestampMs());
    return HttpRes.json(200, out);
  }

  private HttpRes verifyGatewayStationFence(HttpReq req, String stationKey, JsonObject body) {
    long suppliedGen = readOptionalLong(body, "stationFenceGeneration");
    Optional<CheckpointStore.StationFenceRecord> currentOpt =
        checkpointStore.getStationFence(stationKey);
    if (currentOpt.isEmpty() || suppliedGen <= 0L) {
      return HttpRes.error(
          409,
          "STALE_FENCE_TOKEN",
          "Station '"
              + stationKey
              + "' requires an active Gateway station fence lease and positive stationFenceGeneration.");
    }
    CheckpointStore.StationFenceRecord current = currentOpt.get();
    String callerSession = req.caller() != null && req.caller().sessionId() != null
        ? req.caller().sessionId().trim()
        : "";
    if (current.activeSessionId().isEmpty()
        || !current.activeSessionId().equals(callerSession)
        || suppliedGen != current.generation()) {
      return HttpRes.error(
          409,
          "STALE_FENCE_TOKEN",
          "Stale Gateway station fence token (supplied generation "
              + suppliedGen
              + ", current "
              + current.generation()
              + ") rejected for station '"
              + stationKey
              + "'.");
    }
    return null;
  }

  private HttpRes verifyGatewayTagQualityGate(String stationKey) {
    Map<String, String> paths = tagPolicy.requiredReadPaths();
    Map<String, Object> qualities;
    String readError = "";
    try {
      qualities = paths.isEmpty() ? Map.of() : tagQualityReader.read(paths);
    } catch (Exception ex) {
      if (ex instanceof InterruptedException) {
        Thread.currentThread().interrupt();
      }
      readError = "The Gateway could not read PLC tag quality. ";
      qualities = Map.of();
    }
    TagAllowlistPolicy.Decision quality = tagPolicy.verifyMutationInputQualities(qualities);
    if (!quality.allowed()) {
      return HttpRes.error(409, "TAG_QUALITY_BLOCKED", readError + quality.reason());
    }
    for (Map.Entry<String, TagAllowlistPolicy.DeclaredTag> entry :
        tagPolicy.declaredTags().entrySet()) {
      TagAllowlistPolicy.DeclaredTag tag = entry.getValue();
      if (!tag.heartbeat()) {
        continue;
      }
      Object raw = qualities != null ? qualities.get(tag.key()) : null;
      if (!(raw instanceof TagAllowlistPolicy.TagReading reading)
          || !(reading.value() instanceof Number num)) {
        return HttpRes.error(
            409,
            "STATIC_HEARTBEAT",
            "PLC heartbeat tag '"
                + tag.key()
                + "' must report an incrementing numeric counter; non-numeric or missing heartbeat blocks JDE mutation.");
      }
      long current = num.longValue();
      CheckpointStore.HeartbeatCheckResult hb =
          checkpointStore.verifyAndAdvanceHeartbeat(stationKey, tag.key(), current);
      if (hb.status() != CheckpointStore.HeartbeatCheckStatus.INCREMENTED) {
        String detail =
            hb.status() == CheckpointStore.HeartbeatCheckStatus.BASELINE_PENDING
                ? "PLC heartbeat tag '"
                    + tag.key()
                    + "' established baseline counter "
                    + current
                    + "; awaiting next incrementing sample before allowing JDE mutation."
                : "PLC heartbeat tag '"
                    + tag.key()
                    + "' counter did not increment ("
                    + hb.previous()
                    + " -> "
                    + hb.current()
                    + "); static or frozen PLC blocks JDE mutation.";
        return HttpRes.error(409, "STATIC_HEARTBEAT", detail);
      }
    }
    return null;
  }

  /** Lists durable {@code PENDING_PLC_ACK} handshake rows awaiting idempotent Ack_SeqId replay. */
  public HttpRes handleListPendingPlcAcks(HttpReq req, String stationKey) {
    HttpRes guard = enforceSessionAndCsrf(req, false);
    if (guard != null) {
      return guard;
    }
    List<CheckpointStore.PlcAckOutboxRecord> rows = checkpointStore.listPendingPlcAcks(stationKey);
    JsonArray arr = new JsonArray();
    for (CheckpointStore.PlcAckOutboxRecord row : rows) {
      JsonObject obj = new JsonObject();
      obj.addProperty("stationKey", row.stationKey());
      obj.addProperty("scopeKey", row.scopeKey());
      obj.addProperty("attemptId", row.attemptId());
      obj.addProperty("tagKey", row.tagKey());
      obj.addProperty("tagPath", row.tagPath());
      obj.addProperty("ackSeqId", row.ackSeqId());
      obj.addProperty("valueJson", row.valueJson());
      obj.addProperty("status", row.status());
      obj.addProperty("createdAtMs", row.createdAtMs());
      obj.addProperty("updatedAtMs", row.updatedAtMs());
      arr.add(obj);
    }
    JsonObject out = new JsonObject();
    out.add("pendingAcks", arr);
    return HttpRes.json(200, out);
  }

  private HttpRes admitDurableInvoke(
      HttpReq req,
      String stationKey,
      ParsedOperationFence fence,
      String operationName,
      JsonObject requestBody) {
    String callerSession =
        req.caller() != null && req.caller().sessionId() != null
            ? req.caller().sessionId().trim()
            : "";
    long suppliedStationGen = readOptionalLong(requestBody, "stationFenceGeneration");
    String boundOwner = resolveSessionBoundOwner(callerSession, fence.ownerId());
    if (stationKey.isEmpty()
        || fence.lockName().isEmpty()
        || fence.fenceToken().isEmpty()
        || fence.scopeKey().isEmpty()
        || fence.attemptId().isEmpty()
        || fence.revision().isEmpty()
        || boundOwner == null) {
      return HttpRes.error(
          409,
          "LOCK_LOST",
          "Durable AIS invoke requires an active operation-bound server lease fence (stationKey, lockName, ownerId, fenceToken, scopeKey, attemptId, revision).");
    }
    if (callerSession.isEmpty() || suppliedStationGen <= 0L) {
      return HttpRes.error(
          409,
          "STALE_FENCE_TOKEN",
          "Station '"
              + stationKey
              + "' requires an active Gateway station fence lease and positive stationFenceGeneration.");
    }
    CheckpointStore.MutationOutcome outcome =
        checkpointStore.admitDurableDispatch(
            stationKey,
            fence.lockName(),
            boundOwner,
            fence.fenceToken(),
            fence.scopeKey(),
            fence.attemptId(),
            fence.revision(),
            operationName,
            callerSession,
            suppliedStationGen);
    return switch (outcome) {
      case OK -> null;
      case STALE_FENCE -> HttpRes.error(
          409,
          "STALE_FENCE_TOKEN",
          "Station '"
              + stationKey
              + "' fence lease was revoked or replaced during admission; dispatch aborted.");
      case LOCK_LOST -> HttpRes.error(
          409,
          "LOCK_LOST",
          "Station lock '"
              + fence.lockName()
              + "' is no longer held or does not match this durable operation; dispatch aborted.");
      case MISSING_CHECKPOINT, REVISION_CONFLICT -> HttpRes.error(
          409,
          "ATTEMPT_CONFLICT",
          "Durable dispatch refused: persisted pending checkpoint for '"
              + fence.scopeKey()
              + "' does not match attempt '"
              + fence.attemptId()
              + "' and revision '"
              + fence.revision()
              + "'.");
      case ALREADY_ADMITTED -> HttpRes.error(
          409,
          "DISPATCH_ALREADY_ADMITTED",
          "Durable dispatch for scope '"
              + fence.scopeKey()
              + "' attempt '"
              + fence.attemptId()
              + "' was already admitted.");
    };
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
    Optional<CheckpointStore.CheckpointEntry> found =
        checkpointStore.getCheckpointEntry(stationKey, storageKey);
    if (found.isEmpty()) {
      return HttpRes.error(404, "NOT_FOUND", "Checkpoint not found.");
    }
    CheckpointStore.CheckpointEntry entry = found.get();
    JsonObject out = serializeCheckpointEntry(entry);
    checkpointStore
        .getLatestDispatchForScope(stationKey, storageKey)
        .ifPresent(dispatch -> out.add("dispatch", serializeDispatchRecord(dispatch)));
    return HttpRes.json(200, out);
  }

  public HttpRes handleListCheckpoints(HttpReq req, String stationKey, String prefix) {
    HttpRes guard = enforceSessionAndCsrf(req, false);
    if (guard != null) {
      return guard;
    }
    List<CheckpointStore.CheckpointEntry> entries =
        checkpointStore.listCheckpoints(stationKey, prefix);
    List<CheckpointStore.DispatchRecord> dispatches =
        checkpointStore.listDispatches(stationKey, prefix);
    JsonArray entriesArray = new JsonArray();
    for (CheckpointStore.CheckpointEntry entry : entries) {
      entriesArray.add(serializeCheckpointEntry(entry));
    }
    JsonArray dispatchesArray = new JsonArray();
    for (CheckpointStore.DispatchRecord dispatch : dispatches) {
      dispatchesArray.add(serializeDispatchRecord(dispatch));
    }
    JsonObject out = new JsonObject();
    out.add("entries", entriesArray);
    out.add("dispatches", dispatchesArray);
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
    String expectedRevision =
        pickFirstNonBlank(readString(body, "expectedRevision"), req.expectedRevisionHeader());
    String nextRevision =
        pickFirstNonBlank(
            readString(body, "nextRevision"),
            pickFirstNonBlank(req.revisionHeader(), extractJsonStringField(valueJson, "revision")));
    if (nextRevision.isEmpty()) {
      return HttpRes.error(
          400, "BAD_REQUEST", "Checkpoint write requires a non-empty 'nextRevision' field.");
    }
    ParsedOperationFence fence = readOperationFence(req, body);
    String boundOwner = resolveSessionBoundOwner(req.caller().sessionId(), fence.ownerId());
    if (fence.lockName().isEmpty() || fence.fenceToken().isEmpty() || boundOwner == null) {
      return HttpRes.error(
          409,
          "LOCK_LOST",
          "Checkpoint writes require an active server-fenced station lock lease.");
    }
    String attemptId =
        pickFirstNonBlank(fence.attemptId(), extractJsonStringField(valueJson, "attemptId"));
    CheckpointStore.MutationOutcome outcome =
        checkpointStore.putCheckpointCasFenced(
            stationKey,
            storageKey,
            valueJson,
            expectedRevision,
            nextRevision,
            fence.lockName(),
            boundOwner,
            fence.fenceToken(),
            attemptId);
    if (outcome == CheckpointStore.MutationOutcome.LOCK_LOST) {
      return HttpRes.error(
          409,
          "LOCK_LOST",
          "Station lock '"
              + fence.lockName()
              + "' is no longer held by this session; checkpoint write rejected.");
    }
    if (outcome == CheckpointStore.MutationOutcome.REVISION_CONFLICT) {
      return HttpRes.error(
          409,
          "REVISION_CONFLICT",
          "Checkpoint '"
              + storageKey
              + "' revision mismatch; CAS write rejected.");
    }
    JsonObject out = new JsonObject();
    out.addProperty("ok", true);
    out.addProperty("revision", nextRevision);
    return HttpRes.json(200, out);
  }

  public HttpRes handleDeleteCheckpoint(HttpReq req, String stationKey, String storageKey) {
    return handleDeleteCheckpoint(req, stationKey, storageKey, "");
  }

  public HttpRes handleDeleteCheckpoint(
      HttpReq req, String stationKey, String storageKey, String queryExpectedRevision) {
    HttpRes guard = enforceSessionAndCsrf(req, true);
    if (guard != null) {
      return guard;
    }
    JsonObject body = parseObject(req.bodyJson());
    String expectedRevision =
        pickFirstNonBlank(
            queryExpectedRevision,
            pickFirstNonBlank(readString(body, "expectedRevision"), req.expectedRevisionHeader()));
    if (expectedRevision.isEmpty()) {
      return HttpRes.error(
          400, "BAD_REQUEST", "Checkpoint delete requires a non-empty 'expectedRevision'.");
    }
    ParsedOperationFence fence = readOperationFence(req, body);
    String boundOwner = resolveSessionBoundOwner(req.caller().sessionId(), fence.ownerId());
    if (fence.lockName().isEmpty() || fence.fenceToken().isEmpty() || boundOwner == null) {
      return HttpRes.error(
          409,
          "LOCK_LOST",
          "Checkpoint deletes require an active server-fenced station lock lease.");
    }
    CheckpointStore.MutationOutcome outcome =
        checkpointStore.deleteCheckpointCasFenced(
            stationKey,
            storageKey,
            expectedRevision,
            fence.lockName(),
            boundOwner,
            fence.fenceToken());
    if (outcome == CheckpointStore.MutationOutcome.LOCK_LOST) {
      return HttpRes.error(
          409,
          "LOCK_LOST",
          "Station lock '"
              + fence.lockName()
              + "' is no longer held by this session; checkpoint delete rejected.");
    }
    if (outcome == CheckpointStore.MutationOutcome.REVISION_CONFLICT) {
      return HttpRes.error(
          409,
          "REVISION_CONFLICT",
          "Checkpoint '"
              + storageKey
              + "' revision mismatch; CAS delete rejected.");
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
    String scopeKey = pickFirstNonBlank(readString(body, "scopeKey"), req.scopeKeyHeader());
    String attemptId = pickFirstNonBlank(readString(body, "attemptId"), req.attemptIdHeader());
    String revision = pickFirstNonBlank(readString(body, "revision"), req.revisionHeader());
    Optional<CheckpointStore.LockLease> leaseOpt =
        checkpointStore.acquireLockLease(
            stationKey,
            lockName,
            boundOwner,
            CheckpointStore.DEFAULT_LOCK_TTL_MS,
            scopeKey,
            attemptId,
            revision);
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
    if (!lease.scopeKey().isEmpty()) {
      out.addProperty("scopeKey", lease.scopeKey());
    }
    if (!lease.attemptId().isEmpty()) {
      out.addProperty("attemptId", lease.attemptId());
    }
    if (!lease.checkpointRevision().isEmpty()) {
      out.addProperty("revision", lease.checkpointRevision());
    }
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
    if (req.caller() != null) {
      if (req.caller().userId() != null && !req.caller().userId().isBlank()) {
        out.addProperty("userId", req.caller().userId());
      }
      if (req.caller().environment() != null && !req.caller().environment().isBlank()) {
        out.addProperty("environment", req.caller().environment());
      }
      if (req.caller().role() != null && !req.caller().role().isBlank()) {
        out.addProperty("role", req.caller().role());
      }
    }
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

  private static boolean isExplicitReadOnlyInvoke(
      ConnectionProfileConfig profile,
      AisProxyClient.ResolvedUpstreamRoute route,
      String mode,
      JsonObject payload,
      ParsedOperationFence fence) {
    if (fence.hasAnyField() || "mutation".equalsIgnoreCase(mode)) {
      return false;
    }
    if (route instanceof AisProxyClient.ResolvedServiceRoute serviceRoute) {
      return isReadOnlyService(serviceRoute, payload);
    }
    if (route instanceof AisProxyClient.ResolvedOrchestrationRoute orchRoute) {
      return "read".equalsIgnoreCase(mode)
          && profile.isReadOnlyOrchestration(orchRoute.orchestrationName());
    }
    return false;
  }

  private static boolean isReadOnlyService(
      AisProxyClient.ResolvedServiceRoute route, JsonObject payload) {
    if (READ_ONLY_SERVICE_PATHS.contains(route.canonicalPath())) {
      return true;
    }
    if ("/formservice".equals(route.canonicalPath())) {
      return isReadOnlyFormServicePayload(payload);
    }
    return false;
  }

  private static boolean isReadOnlyFormServicePayload(JsonObject payload) {
    if (payload == null) {
      return false;
    }
    String action = readString(payload, "formServiceAction");
    if (!"R".equalsIgnoreCase(action)) {
      return false;
    }
    for (Map.Entry<String, JsonElement> entry : payload.entrySet()) {
      String key = entry.getKey();
      if (!READ_ONLY_FORMSERVICE_KEYS.contains(key)) {
        return false;
      }
      if ("formActions".equals(key)) {
        JsonElement val = entry.getValue();
        if (val != null && !val.isJsonNull()) {
          if (!val.isJsonArray()) {
            return false;
          }
          for (JsonElement item : val.getAsJsonArray()) {
            if (!isReadOnlyFormAction(item)) {
              return false;
            }
          }
        }
      }
    }
    return true;
  }

  private static boolean isReadOnlyFormAction(JsonElement item) {
    if (item == null || !item.isJsonObject()) {
      return false;
    }
    JsonObject obj = item.getAsJsonObject();
    JsonElement cmdElem = obj.get("command");
    if (cmdElem == null || !cmdElem.isJsonPrimitive() || !cmdElem.getAsJsonPrimitive().isString()) {
      return false;
    }
    if (!READ_ONLY_FORM_ACTION_COMMANDS.contains(cmdElem.getAsString())) {
      return false;
    }
    for (Map.Entry<String, JsonElement> field : obj.entrySet()) {
      if (!READ_ONLY_FORM_ACTION_KEYS.contains(field.getKey())) {
        return false;
      }
      JsonElement val = field.getValue();
      if (val != null && !val.isJsonNull() && !val.isJsonPrimitive()) {
        return false;
      }
    }
    return true;
  }

  private static ParsedOperationFence readOperationFence(HttpReq req, JsonObject body) {
    String lockName = pickFirstNonBlank(readString(body, "lockName"), req.lockNameHeader());
    String fenceToken =
        pickFirstNonBlank(
            readString(body, "lockFenceToken"),
            pickFirstNonBlank(readString(body, "fenceToken"), req.lockFenceHeader()));
    String ownerId = pickFirstNonBlank(readString(body, "lockOwnerId"), req.lockOwnerHeader());
    String scopeKey = pickFirstNonBlank(readString(body, "scopeKey"), req.scopeKeyHeader());
    String attemptId = pickFirstNonBlank(readString(body, "attemptId"), req.attemptIdHeader());
    String revision = pickFirstNonBlank(readString(body, "revision"), req.revisionHeader());
    return new ParsedOperationFence(lockName, ownerId, fenceToken, scopeKey, attemptId, revision);
  }

  private static JsonObject serializeCheckpointEntry(CheckpointStore.CheckpointEntry entry) {
    JsonObject out = new JsonObject();
    out.addProperty("key", entry.storageKey());
    out.addProperty("value", entry.valueJson());
    out.addProperty("revision", entry.revision());
    out.addProperty("updatedAtMs", entry.updatedAtMs());
    return out;
  }

  private static JsonObject serializeDispatchRecord(CheckpointStore.DispatchRecord dispatch) {
    JsonObject out = new JsonObject();
    out.addProperty("scopeKey", dispatch.scopeKey());
    out.addProperty("attemptId", dispatch.attemptId());
    out.addProperty("revision", dispatch.revision());
    out.addProperty("fenceToken", dispatch.fenceToken());
    out.addProperty("operationName", dispatch.operationName());
    out.addProperty("status", dispatch.status());
    out.addProperty("admittedAtMs", dispatch.admittedAtMs());
    out.addProperty("updatedAtMs", dispatch.updatedAtMs());
    return out;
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

  private static String extractJsonStringField(String rawJson, String key) {
    JsonObject obj = parseObject(rawJson);
    return readString(obj, key);
  }

  private static long readOptionalLong(JsonObject obj, String key) {
    if (obj == null || !obj.has(key) || obj.get(key).isJsonNull()) {
      return 0L;
    }
    try {
      return obj.get(key).getAsLong();
    } catch (Exception ignored) {
      return 0L;
    }
  }

  private static String readString(JsonObject obj, String key) {
    if (obj == null || !obj.has(key) || obj.get(key).isJsonNull()) {
      return "";
    }
    return obj.get(key).getAsString().trim();
  }

  private static boolean readOptionalBoolean(JsonObject obj, String key) {
    if (obj == null || !obj.has(key) || obj.get(key).isJsonNull()) {
      return false;
    }
    return obj.get(key).isJsonPrimitive()
        && obj.get(key).getAsJsonPrimitive().isBoolean()
        && obj.get(key).getAsBoolean();
  }

  private static String extractMultipartBoundary(String contentType) {
    if (contentType == null || contentType.isBlank()) {
      return "";
    }
    String[] segments = contentType.split(";", -1);
    if (segments.length == 0) {
      return "";
    }
    String mediaType = segments[0].trim().toLowerCase(java.util.Locale.ROOT);
    if (!"multipart/form-data".equals(mediaType)) {
      return "";
    }
    String found = "";
    for (int i = 1; i < segments.length; i++) {
      String trimmed = segments[i].trim();
      if (trimmed.isEmpty()) {
        return "";
      }
      int eq = trimmed.indexOf('=');
      if (eq <= 0) {
        return "";
      }
      String paramName = trimmed.substring(0, eq).trim();
      if (!"boundary".equalsIgnoreCase(paramName)) {
        return "";
      }
      if (!found.isEmpty()) {
        return "";
      }
      String val = trimmed.substring(eq + 1).trim();
      if (val.length() >= 2 && val.startsWith("\"") && val.endsWith("\"")) {
        val = val.substring(1, val.length() - 1);
      }
      if (val.isEmpty() || val.length() > 70) {
        return "";
      }
      for (int c = 0; c < val.length(); c++) {
        char ch = val.charAt(c);
        if (ch <= 0x20 || ch > 0x7E || ch == '"' || ch == ';' || ch == '\\') {
          return "";
        }
      }
      found = val;
    }
    return found;
  }

  private static boolean isStrictRequestDisposition(String headerValue) {
    if (headerValue == null || headerValue.isBlank()) {
      return false;
    }
    List<String> tokens = new java.util.ArrayList<>();
    StringBuilder current = new StringBuilder();
    boolean inQuotes = false;
    boolean escaped = false;
    for (int i = 0; i < headerValue.length(); i++) {
      char ch = headerValue.charAt(i);
      if (escaped) {
        current.append(ch);
        escaped = false;
      } else if (ch == '\\' && inQuotes) {
        escaped = true;
      } else if (ch == '"') {
        inQuotes = !inQuotes;
        current.append(ch);
      } else if (ch == ';' && !inQuotes) {
        tokens.add(current.toString().trim());
        current.setLength(0);
      } else {
        current.append(ch);
      }
    }
    if (inQuotes || escaped) {
      return false;
    }
    tokens.add(current.toString().trim());
    if (tokens.isEmpty() || !"form-data".equalsIgnoreCase(tokens.get(0))) {
      return false;
    }
    boolean sawRequestName = false;
    for (int i = 1; i < tokens.size(); i++) {
      String param = tokens.get(i);
      if (param.isEmpty()) {
        return false;
      }
      int eq = param.indexOf('=');
      if (eq <= 0) {
        return false;
      }
      String pName = param.substring(0, eq).trim().toLowerCase(java.util.Locale.ROOT);
      String pVal = param.substring(eq + 1).trim();
      if (pVal.length() >= 2 && pVal.startsWith("\"") && pVal.endsWith("\"")) {
        pVal = pVal.substring(1, pVal.length() - 1);
      }
      if (!"name".equals(pName)) {
        return false;
      }
      if (sawRequestName || !"request".equals(pVal)) {
        return false;
      }
      sawRequestName = true;
    }
    return sawRequestName;
  }

  private static boolean isAllowedRequestPartContentType(String headerValue) {
    if (headerValue == null || headerValue.isBlank()) {
      return false;
    }
    String[] segments = headerValue.split(";", -1);
    if (segments.length == 0) {
      return false;
    }
    String media = segments[0].trim().toLowerCase(java.util.Locale.ROOT);
    if (!"application/json".equals(media) && !"text/plain".equals(media)) {
      return false;
    }
    boolean sawCharset = false;
    for (int i = 1; i < segments.length; i++) {
      String param = segments[i].trim();
      if (param.isEmpty()) {
        return false;
      }
      int eq = param.indexOf('=');
      if (eq <= 0) {
        return false;
      }
      String pName = param.substring(0, eq).trim().toLowerCase(java.util.Locale.ROOT);
      String pVal = param.substring(eq + 1).trim();
      if (pVal.length() >= 2 && pVal.startsWith("\"") && pVal.endsWith("\"")) {
        pVal = pVal.substring(1, pVal.length() - 1);
      }
      if (!"charset".equals(pName) || sawCharset || !"utf-8".equalsIgnoreCase(pVal)) {
        return false;
      }
      sawCharset = true;
    }
    return true;
  }

  private static Optional<String> decodeStrictUtf8(byte[] bytes) {
    try {
      java.nio.charset.CharsetDecoder decoder =
          StandardCharsets.UTF_8
              .newDecoder()
              .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
              .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT);
      return Optional.of(decoder.decode(java.nio.ByteBuffer.wrap(bytes)).toString());
    } catch (java.nio.charset.CharacterCodingException ex) {
      return Optional.empty();
    }
  }

  /**
   * Strictly parses an RFC 2046 CRLF-framed {@code multipart/form-data} body and returns the
   * strict UTF-8 JSON body of the single {@code request} part iff the body contains strictly one
   * non-file {@code form-data; name="request"} part with a valid closing boundary at EOF and zero
   * file parts.
   */
  public static Optional<String> parseSingleRequestMultipartPart(
      String contentType, byte[] rawMultipartBody) {
    if (rawMultipartBody == null || rawMultipartBody.length == 0) {
      return Optional.empty();
    }
    String boundary = extractMultipartBoundary(contentType);
    if (boundary.isEmpty()) {
      return Optional.empty();
    }
    String raw = new String(rawMultipartBody, StandardCharsets.ISO_8859_1);
    String openPrefix = "--" + boundary + "\r\n";
    if (!raw.startsWith(openPrefix)) {
      return Optional.empty();
    }
    int pos = openPrefix.length();
    int headerEnd = raw.indexOf("\r\n\r\n", pos);
    if (headerEnd < 0) {
      return Optional.empty();
    }
    String headerBlock = raw.substring(pos, headerEnd);
    String[] headerLines = headerBlock.split("\r\n", -1);
    int dispositionCount = 0;
    int contentTypeCount = 0;
    int transferEncodingCount = 0;
    boolean validDisposition = false;
    for (String line : headerLines) {
      if (line.isEmpty()
          || Character.isWhitespace(line.charAt(0))
          || line.indexOf('\r') >= 0
          || line.indexOf('\n') >= 0) {
        return Optional.empty();
      }
      int colon = line.indexOf(':');
      if (colon <= 0) {
        return Optional.empty();
      }
      String hName = line.substring(0, colon).trim();
      String hVal = line.substring(colon + 1).trim();
      if (hName.isEmpty()) {
        return Optional.empty();
      }
      if ("Content-Disposition".equalsIgnoreCase(hName)) {
        dispositionCount += 1;
        validDisposition = isStrictRequestDisposition(hVal);
      } else if ("Content-Type".equalsIgnoreCase(hName)) {
        contentTypeCount += 1;
        if (contentTypeCount > 1 || !isAllowedRequestPartContentType(hVal)) {
          return Optional.empty();
        }
      } else if ("Content-Transfer-Encoding".equalsIgnoreCase(hName)) {
        transferEncodingCount += 1;
        String enc = hVal.toLowerCase(java.util.Locale.ROOT);
        if (transferEncodingCount > 1
            || (!"7bit".equals(enc) && !"8bit".equals(enc) && !"binary".equals(enc))) {
          return Optional.empty();
        }
      } else {
        return Optional.empty();
      }
    }
    if (dispositionCount != 1 || !validDisposition) {
      return Optional.empty();
    }
    int bodyStart = headerEnd + 4;
    String crlfDelim = "\r\n--" + boundary;
    int delimPos = raw.indexOf(crlfDelim, bodyStart);
    if (delimPos < 0) {
      return Optional.empty();
    }
    int closeMarkerPos = delimPos + crlfDelim.length();
    if (!raw.startsWith("--", closeMarkerPos)) {
      return Optional.empty();
    }
    String trailing = raw.substring(closeMarkerPos + 2);
    if (!trailing.isEmpty() && !"\r\n".equals(trailing)) {
      return Optional.empty();
    }
    byte[] bodyBytes = java.util.Arrays.copyOfRange(rawMultipartBody, bodyStart, delimPos);
    Optional<String> decoded = decodeStrictUtf8(bodyBytes);
    if (decoded.isEmpty()) {
      return Optional.empty();
    }
    String json = decoded.get().trim();
    return json.isEmpty() ? Optional.empty() : Optional.of(json);
  }

  static boolean hasOnlyRequestMultipartPart(String contentType, byte[] rawMultipartBody) {
    return parseSingleRequestMultipartPart(contentType, rawMultipartBody).isPresent();
  }

  private static String pickFirstNonBlank(String a, String b) {
    if (a != null && !a.isBlank()) {
      return a.trim();
    }
    return b != null ? b.trim() : "";
  }
}
