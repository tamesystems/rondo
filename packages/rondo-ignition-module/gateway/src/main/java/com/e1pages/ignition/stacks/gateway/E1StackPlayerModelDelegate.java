package com.e1pages.ignition.stacks.gateway;

import com.e1pages.ignition.stacks.common.TagAllowlistPolicy;
import com.inductiveautomation.ignition.common.gson.Gson;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.tags.model.TagPath;
import com.inductiveautomation.ignition.common.tags.paths.parser.TagPathParser;
import com.inductiveautomation.ignition.gateway.model.GatewayContext;
import com.inductiveautomation.perspective.common.api.PropertyType;
import com.inductiveautomation.perspective.gateway.api.Component;
import com.inductiveautomation.perspective.gateway.api.ComponentModelDelegate;
import com.inductiveautomation.perspective.gateway.api.Session;
import com.inductiveautomation.perspective.gateway.api.WebAuthStatus;
import com.inductiveautomation.perspective.gateway.messages.EventFiredMsg;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Perspective {@link ComponentModelDelegate} for {@code e1.stacks.player}. Enforces {@link
 * TagAllowlistPolicy} (baked specs + Mode A catalog / Gateway allowlist), station-global lock
 * fencing, durable {@code PENDING_PLC_ACK} outbox recording, and Perspective user/environment/role
 * identity binding before forwarding {@code writeTag} actions to Ignition's TagManager.
 */
public final class E1StackPlayerModelDelegate extends ComponentModelDelegate {

  private static final SecureRandom SECURE_RANDOM = new SecureRandom();
  private static final Gson GSON = new Gson();

  private final GatewayContext gatewayContext;
  private final AisSessionVault sessionVault;
  private final TagAllowlistPolicy gatewayTagPolicy;
  private final CheckpointStore checkpointStore;
  private volatile String boundSessionId = "";
  private volatile String boundPerspectiveToken = "";
  private volatile String boundUserId = "";
  private volatile String boundEnvironment = "";
  private volatile String boundRole = "";

  public E1StackPlayerModelDelegate(
      Component component,
      GatewayContext gatewayContext,
      AisSessionVault sessionVault,
      TagAllowlistPolicy gatewayTagPolicy,
      CheckpointStore checkpointStore) {
    super(component);
    this.gatewayContext = gatewayContext;
    this.sessionVault = sessionVault;
    this.gatewayTagPolicy = gatewayTagPolicy;
    this.checkpointStore = checkpointStore;
  }

  public E1StackPlayerModelDelegate(
      Component component, GatewayContext gatewayContext, AisSessionVault sessionVault) {
    this(component, gatewayContext, sessionVault, null, null);
  }

  public E1StackPlayerModelDelegate(Component component, GatewayContext gatewayContext) {
    this(component, gatewayContext, null, null, null);
  }

  @Override
  protected void onStartup() {
    log.debugf("Starting E1StackPlayerModelDelegate for %s", component.getComponentAddressPath());
    bindPerspectiveSessionIdentity();
  }

  @Override
  protected void onShutdown() {
    String tokenToRevoke = boundPerspectiveToken;
    String sessionId = boundSessionId;
    String userId = boundUserId;
    boundPerspectiveToken = "";
    try {
      Runnable releaseFenceSafe =
          () -> {
            if (checkpointStore != null && !sessionId.isEmpty()) {
              try {
                checkpointStore.releaseStationFenceForSession(sessionId);
              } catch (RuntimeException ex) {
                log.warnf(
                    "Failed releasing station fence during shutdown for session %s: %s",
                    sessionId, ex.getMessage());
              }
            }
          };
      if (sessionVault != null) {
        sessionVault.revokePerspectiveTokenAndCleanupSession(
            tokenToRevoke, sessionId, userId, releaseFenceSafe);
      } else {
        releaseFenceSafe.run();
      }
    } finally {
      log.debugf(
          "Shutting down E1StackPlayerModelDelegate for %s", component.getComponentAddressPath());
    }
  }

  private void bindPerspectiveSessionIdentity() {
    try {
      Session session = component.getSession();
      if (session == null) {
        return;
      }
      String sessionId = session.getSessionId() != null ? session.getSessionId().toString() : "";
      this.boundSessionId = sessionId;
      WebAuthStatus authStatus = session.getWebAuthStatus();
      String userId = "";
      String environment = "";
      String role = "";
      String bearer = "";
      if (authStatus != null) {
        if (authStatus.getUser().isPresent()) {
          userId = authStatus.getUser().get().getUserName();
          var roles = authStatus.getUser().get().getRoles();
          if (roles != null && !roles.isEmpty()) {
            role = roles.iterator().next();
          }
        }
        JsonObject attrs = authStatus.getIdpAttributes();
        bearer = readFirstTokenField(attrs);
        environment = readFirstStringField(attrs, "jde_environment", "environment", "env");
        if (role.isEmpty()) {
          role = readFirstStringField(attrs, "jde_role", "role");
        }
      }
      if (bearer.isEmpty() || environment.isEmpty()) {
        Optional<QualifiedValue> authProp =
            session.getPropertyTreeOf(PropertyType.props).read("auth");
        if (authProp.isPresent() && authProp.get().getValue() != null) {
          JsonObject authObj = toJsonObject(authProp.get().getValue());
          if (bearer.isEmpty()) {
            bearer = readFirstTokenField(authObj);
          }
          if (environment.isEmpty()) {
            environment = readFirstStringField(authObj, "jde_environment", "environment", "env");
          }
          if (role.isEmpty()) {
            role = readFirstStringField(authObj, "jde_role", "role");
          }
        }
      }
      this.boundUserId = userId != null ? userId.trim() : "";
      this.boundEnvironment = environment != null ? environment.trim() : "";
      this.boundRole = role != null ? role.trim() : "";
      String perspectiveToken = "";
      if (sessionVault != null && !sessionId.isEmpty()) {
        byte[] rawToken = new byte[32];
        SECURE_RANDOM.nextBytes(rawToken);
        perspectiveToken = HexFormat.of().formatHex(rawToken);
        this.boundPerspectiveToken = perspectiveToken;
        sessionVault.registerPerspectiveDelegateSession(
            perspectiveToken, sessionId, this.boundUserId, bearer);
      } else if (sessionVault != null && !bearer.isEmpty()) {
        sessionVault.putOidcBearer(sessionId, bearer);
        if (!this.boundUserId.isEmpty()) {
          sessionVault.putOidcBearer("user:" + this.boundUserId, bearer);
        }
      }
      if (!this.boundUserId.isEmpty()
          || !this.boundEnvironment.isEmpty()
          || !this.boundRole.isEmpty()
          || !perspectiveToken.isEmpty()) {
        JsonObject identity = new JsonObject();
        identity.addProperty("userId", this.boundUserId);
        if (!this.boundEnvironment.isEmpty()) {
          identity.addProperty("environment", this.boundEnvironment);
        }
        if (!this.boundRole.isEmpty()) {
          identity.addProperty("role", this.boundRole);
        }
        if (!perspectiveToken.isEmpty()) {
          identity.addProperty("perspectiveSessionToken", perspectiveToken);
        }
        fireEvent("onSessionIdentity", identity);
      }
    } catch (Exception ex) {
      log.debugf("Could not inspect Perspective session identity attributes: %s", ex.getMessage());
    }
  }

  private static String readFirstStringField(JsonObject obj, String... keys) {
    if (obj == null) {
      return "";
    }
    for (String key : keys) {
      if (obj.has(key) && obj.get(key).isJsonPrimitive()) {
        String val = obj.get(key).getAsString().trim();
        if (!val.isEmpty()) {
          return val;
        }
      }
    }
    return "";
  }

  private static String readFirstTokenField(JsonObject obj) {
    if (obj == null) {
      return "";
    }
    String found = readFirstStringField(obj, "access_token", "accessToken", "id_token", "idToken", "token");
    if (!found.isEmpty()) {
      return found;
    }
    if (obj.has("idpAttributes") && obj.get("idpAttributes").isJsonObject()) {
      return readFirstTokenField(obj.getAsJsonObject("idpAttributes"));
    }
    return "";
  }

  @Override
  public void handleEvent(EventFiredMsg msg) {
    if (msg == null || !"writeTag".equals(msg.getEventName())) {
      super.handleEvent(msg);
      return;
    }
    JsonObject payload = msg.getEvent();
    String tagKey = readPayloadString(payload, "tagKey");
    Object value = extractJavaValue(payload != null ? payload.get("value") : null);
    String requestId = readPayloadString(payload, "requestId");
    String claimedTagPath = readPayloadString(payload, "tagPath");
    String scopeKey = readPayloadString(payload, "scopeKey");
    String attemptId = readPayloadString(payload, "attemptId");
    String ackSeqId = readPayloadString(payload, "ackSeqId");
    String stationKey = readStationKey();
    long suppliedFenceGen = readOptionalLong(payload, "stationFenceGeneration");

    String stationFenceErr = verifyStationFence(stationKey, suppliedFenceGen);
    if (stationFenceErr != null) {
      rejectWrite(tagKey, requestId, stationFenceErr);
      return;
    }

    if (checkpointStore != null
        && !stationKey.isEmpty()
        && !boundSessionId.isEmpty()
        && checkpointStore.isStationLockedByOther(stationKey, boundSessionId + "::")) {
      rejectWrite(
          tagKey,
          requestId,
          "Station '" + stationKey + "' is actively locked by another HMI session; PLC tag write blocked.");
      return;
    }

    TagAllowlistPolicy policy = buildEffectiveTagPolicy();
    String snapshotError = verifyServerTagSnapshotAndPublish(stationKey, policy);
    if (snapshotError != null) {
      log.warnf("Blocked Perspective writeTag for '%s': %s", tagKey, snapshotError);
      rejectWrite(tagKey, requestId, snapshotError);
      return;
    }
    Map<String, String> designerOutputs = readDesignerTagOutputs();
    TagAllowlistPolicy.Decision decision =
        policy.authorizeWrite(tagKey, designerOutputs, claimedTagPath);
    if (!decision.allowed()) {
      log.warnf("Blocked Perspective writeTag for '%s': %s", tagKey, decision.reason());
      rejectWrite(tagKey, requestId, decision.reason());
      return;
    }

    // Atomically verify the Gateway station fence, record PENDING_PLC_ACK, and hand off
    // writeAsync while holding the station fence mutex + dbMonitor so concurrent force-unlock
    // cannot interleave between fence verification and PLC write handoff.
    boolean trackAck =
        checkpointStore != null
            && !stationKey.isEmpty()
            && !scopeKey.isEmpty()
            && !attemptId.isEmpty()
            && !ackSeqId.isEmpty();
    TagPath parsedPath;
    try {
      parsedPath = TagPathParser.parse(decision.resolvedTagPath());
    } catch (Exception ex) {
      log.errorf("Failed parsing Ignition tag path '%s'", decision.resolvedTagPath(), ex);
      rejectWrite(tagKey, requestId, ex.getMessage());
      return;
    }
    if (checkpointStore == null) {
      rejectWrite(
          tagKey,
          requestId,
          "STALE_FENCE_TOKEN: Station fence enforcement requires an active Gateway checkpoint store.");
      return;
    }
    RuntimeException[] dispatchFailure = new RuntimeException[1];
    String atomicFenceErr =
        checkpointStore.executeUnderStationFence(
            stationKey,
            boundSessionId,
            suppliedFenceGen,
            () -> {
              if (trackAck) {
                checkpointStore.recordPendingPlcAck(
                    stationKey,
                    scopeKey,
                    attemptId,
                    tagKey,
                    decision.resolvedTagPath(),
                    ackSeqId,
                    GSON.toJson(value));
              }
              try {
                gatewayContext
                    .getTagManager()
                    .writeAsync(List.of(parsedPath), List.of(value))
                    .whenComplete(
                        (codes, err) -> {
                          JsonObject result = new JsonObject();
                          result.addProperty("tagKey", tagKey);
                          result.addProperty("tagPath", decision.resolvedTagPath());
                          if (!requestId.isEmpty()) {
                            result.addProperty("requestId", requestId);
                          }
                          QualityCode code =
                              codes != null && !codes.isEmpty() ? codes.get(0) : null;
                          boolean ok =
                              err == null
                                  && code != null
                                  && TagAllowlistPolicy.normalizeQuality(code.getCode())
                                      == TagAllowlistPolicy.NormalizedQuality.GOOD;
                          boolean definitiveRejection =
                              err == null && code != null && isDefinitiveTagWriteRejection(code);
                          if (ok) {
                            if (trackAck) {
                              checkpointStore.settlePlcAck(
                                  stationKey, scopeKey, attemptId, tagKey, "ACK_CONFIRMED");
                            }
                            result.addProperty("ok", true);
                            result.addProperty("status", "confirmed");
                          } else if (definitiveRejection) {
                            if (trackAck) {
                              checkpointStore.settlePlcAck(
                                  stationKey, scopeKey, attemptId, tagKey, "ACK_FAILED");
                            }
                            result.addProperty("ok", false);
                            result.addProperty("status", "rejected");
                            result.addProperty("reason", code.getName());
                          } else {
                            // After writeAsync handoff, exceptions, missing quality codes, or
                            // non-definitive qualities cannot prove the PLC ignored the write.
                            // Keep PENDING_PLC_ACK intact and report uncertain for reconciliation.
                            result.addProperty("status", "uncertain");
                            String reason =
                                err != null
                                    ? err.getMessage()
                                    : (code != null
                                        ? code.getName()
                                        : "Missing PLC quality code after write handoff.");
                            if (reason != null && !reason.isBlank()) {
                              result.addProperty("reason", reason);
                            }
                          }
                          fireEvent("onTagWriteResult", result);
                        });
              } catch (RuntimeException ex) {
                if (trackAck) {
                  checkpointStore.settlePlcAck(
                      stationKey, scopeKey, attemptId, tagKey, "ACK_FAILED");
                }
                dispatchFailure[0] = ex;
              }
            });
    if (atomicFenceErr != null) {
      rejectWrite(tagKey, requestId, atomicFenceErr);
      return;
    }
    if (dispatchFailure[0] != null) {
      log.errorf(
          "Failed writing Ignition tag path '%s'",
          decision.resolvedTagPath(), dispatchFailure[0]);
      rejectWrite(tagKey, requestId, dispatchFailure[0].getMessage());
    }
  }

  private static final java.util.Set<String> DEFINITIVE_TAG_WRITE_REJECTION_CODES =
      java.util.Set.of(
          "bad_accessdenied",
          "bad_readonly",
          "bad_notwritable",
          "bad_notfound",
          "bad_disabled",
          "bad_outofrange",
          "bad_unsupported",
          "bad_typemismatch",
          "bad_unauthorized",
          "error_typeconversion",
          "error_configuration");

  private static boolean isDefinitiveTagWriteRejection(QualityCode code) {
    if (code == null || code.getName() == null) {
      return false;
    }
    String normalized = code.getName().trim().toLowerCase(java.util.Locale.ROOT);
    return DEFINITIVE_TAG_WRITE_REJECTION_CODES.contains(normalized);
  }

  private String verifyServerTagSnapshotAndPublish(String stationKey, TagAllowlistPolicy policy) {
    if (policy == null || gatewayContext == null || gatewayContext.getTagManager() == null) {
      return null;
    }
    Map<String, String> requiredPaths = policy.requiredReadPaths();
    if (requiredPaths.isEmpty()) {
      return null;
    }
    List<String> keys = new java.util.ArrayList<>(requiredPaths.keySet());
    List<TagPath> paths = new java.util.ArrayList<>(keys.size());
    try {
      for (String key : keys) {
        paths.add(TagPathParser.parse(requiredPaths.get(key)));
      }
      List<QualifiedValue> values =
          gatewayContext
              .getTagManager()
              .readAsync(paths)
              .get(3, java.util.concurrent.TimeUnit.SECONDS);
      Map<String, Object> readings = new LinkedHashMap<>();
      JsonObject serverTagsJson = new JsonObject();
      Long latestHeartbeat = null;
      long latestHbTs = 0L;
      for (int i = 0; i < keys.size(); i++) {
        String key = keys.get(i);
        QualifiedValue qv = i < values.size() ? values.get(i) : null;
        long ts = qv != null && qv.getTimestamp() != null ? qv.getTimestamp().getTime() : 0L;
        Object val = qv != null ? qv.getValue() : null;
        int qCode = qv != null && qv.getQuality() != null ? qv.getQuality().getCode() : 0;
        readings.put(key, new TagAllowlistPolicy.TagReading(qCode, ts, val));
        JsonObject tagEntry = new JsonObject();
        TagAllowlistPolicy.NormalizedQuality norm = TagAllowlistPolicy.normalizeQuality(qCode);
        tagEntry.addProperty("quality", norm.name().toLowerCase(java.util.Locale.ROOT));
        if (val instanceof Number n) {
          tagEntry.addProperty("value", n);
        } else if (val instanceof Boolean b) {
          tagEntry.addProperty("value", b);
        } else if (val != null) {
          tagEntry.addProperty("value", val.toString());
        }
        serverTagsJson.add(key, tagEntry);
        TagAllowlistPolicy.DeclaredTag decl = policy.declaredTags().get(key);
        if (decl != null && decl.heartbeat()) {
          if (!(val instanceof Number num)) {
            return "STATIC_HEARTBEAT: PLC heartbeat tag '" + key + "' must be an incrementing number.";
          }
          if (checkpointStore == null) {
            return "STATIC_HEARTBEAT: Station heartbeat store unavailable; PLC write blocked.";
          }
          long current = num.longValue();
          CheckpointStore.HeartbeatCheckResult hb =
              checkpointStore.verifyAndAdvanceHeartbeat(stationKey, key, current);
          if (hb.status() != CheckpointStore.HeartbeatCheckStatus.INCREMENTED) {
            return hb.status() == CheckpointStore.HeartbeatCheckStatus.BASELINE_PENDING
                ? "STATIC_HEARTBEAT: PLC heartbeat tag '"
                    + key
                    + "' established baseline counter "
                    + current
                    + "; awaiting next incrementing sample."
                : "STATIC_HEARTBEAT: PLC heartbeat tag '" + key + "' did not increment.";
          }
          latestHeartbeat = current;
          latestHbTs = ts;
        }
      }
      if (latestHeartbeat != null) {
        JsonObject snap = new JsonObject();
        JsonObject hbObj = new JsonObject();
        hbObj.addProperty("counter", latestHeartbeat);
        hbObj.addProperty("observedAtMs", latestHbTs);
        snap.add("currentHeartbeat", hbObj);
        snap.add("serverTags", serverTagsJson);
        fireEvent("onServerTagSnapshot", snap);
      }
      TagAllowlistPolicy.Decision quality = policy.verifyMutationInputQualities(readings);
      return quality.allowed() ? null : quality.reason();
    } catch (Exception ex) {
      if (ex instanceof InterruptedException) {
        Thread.currentThread().interrupt();
      }
      return "Gateway could not verify server PLC tag quality before tag write: " + ex.getMessage();
    }
  }

  private String verifyStationFence(String stationKey, long suppliedFenceGen) {
    if (checkpointStore == null || stationKey == null || stationKey.isEmpty() || boundSessionId.isEmpty()) {
      return "STALE_FENCE_TOKEN: Station fence enforcement requires an active Perspective session and Gateway checkpoint store.";
    }
    if (suppliedFenceGen <= 0L) {
      return "STALE_FENCE_TOKEN: PLC tag write for station '"
          + stationKey
          + "' requires a positive Gateway stationFenceGeneration.";
    }
    Optional<CheckpointStore.StationFenceRecord> activeFence =
        checkpointStore.getStationFence(stationKey);
    if (activeFence.isEmpty()) {
      return "STALE_FENCE_TOKEN: Station '"
          + stationKey
          + "' has no active Gateway station fence lease.";
    }
    CheckpointStore.StationFenceRecord fence = activeFence.get();
    if (fence.activeSessionId().isEmpty()
        || !fence.activeSessionId().equals(boundSessionId)
        || suppliedFenceGen != fence.generation()) {
      return "STALE_FENCE_TOKEN: Station '"
          + stationKey
          + "' fence lease belongs to another session or was force-unlocked.";
    }
    return null;
  }

  private void rejectWrite(String tagKey, String requestId, String reason) {
    JsonObject error = new JsonObject();
    error.addProperty("tagKey", tagKey);
    error.addProperty("ok", false);
    if (!requestId.isEmpty()) {
      error.addProperty("requestId", requestId);
    }
    error.addProperty("reason", reason != null ? reason : "Tag write rejected.");
    fireEvent("onTagWriteRejected", error);
  }

  private static long readOptionalLong(JsonObject payload, String key) {
    if (payload == null || !payload.has(key) || payload.get(key).isJsonNull()) {
      return 0L;
    }
    JsonElement el = payload.get(key);
    if (!el.isJsonPrimitive()) {
      return 0L;
    }
    try {
      return el.getAsLong();
    } catch (RuntimeException ex) {
      return 0L;
    }
  }

  private static String readPayloadString(JsonObject payload, String key) {
    return payload != null && payload.has(key) && !payload.get(key).isJsonNull()
        ? payload.get(key).getAsString().trim()
        : "";
  }

  private String readStationKey() {
    Optional<QualifiedValue> raw =
        component.getPropertyTreeOf(PropertyType.props).read("stationKey");
    if (raw.isPresent() && raw.get().getValue() != null) {
      String value = String.valueOf(raw.get().getValue()).trim();
      if (!value.isEmpty()) {
        return value;
      }
    }
    return "hmi-station";
  }

  private TagAllowlistPolicy buildEffectiveTagPolicy() {
    TagAllowlistPolicy bakedPolicy = buildPolicyFromSpecProp("bakedSpec");
    if (gatewayTagPolicy != null) {
      return gatewayTagPolicy.mergedWith(bakedPolicy);
    }
    return bakedPolicy;
  }

  private TagAllowlistPolicy buildPolicyFromSpecProp(String propName) {
    Map<String, TagAllowlistPolicy.DeclaredTag> declared = new LinkedHashMap<>();
    Optional<QualifiedValue> rawSpec =
        component.getPropertyTreeOf(PropertyType.props).read(propName);
    if (rawSpec.isEmpty() || rawSpec.get().getValue() == null) {
      return new TagAllowlistPolicy(declared);
    }
    JsonObject specObj = toJsonObject(rawSpec.get().getValue());
    if (specObj == null || !specObj.has("tags") || !specObj.get("tags").isJsonObject()) {
      return new TagAllowlistPolicy(declared);
    }
    JsonObject tagsObj = specObj.getAsJsonObject("tags");
    for (Map.Entry<String, JsonElement> entry : tagsObj.entrySet()) {
      if (!entry.getValue().isJsonObject()) {
        continue;
      }
      JsonObject tagSpec = entry.getValue().getAsJsonObject();
      String modeStr =
          tagSpec.has("mode") && !tagSpec.get("mode").isJsonNull()
              ? tagSpec.get("mode").getAsString()
              : "read";
      TagAllowlistPolicy.TagMode mode =
          "write".equalsIgnoreCase(modeStr)
              ? TagAllowlistPolicy.TagMode.WRITE
              : TagAllowlistPolicy.TagMode.READ;
      String defaultPath =
          tagSpec.has("defaultPath") && !tagSpec.get("defaultPath").isJsonNull()
              ? tagSpec.get("defaultPath").getAsString()
              : "";
      boolean requireGood =
          !tagSpec.has("requireGoodQuality")
              || tagSpec.get("requireGoodQuality").isJsonNull()
              || tagSpec.get("requireGoodQuality").getAsBoolean();
      long maxAgeMs =
          tagSpec.has("maxAgeMs") && tagSpec.get("maxAgeMs").isJsonPrimitive()
              ? tagSpec.get("maxAgeMs").getAsLong()
              : 0L;
      boolean heartbeat =
          tagSpec.has("heartbeat")
              && tagSpec.get("heartbeat").isJsonPrimitive()
              && tagSpec.get("heartbeat").getAsBoolean();
      declared.put(
          entry.getKey(),
          new TagAllowlistPolicy.DeclaredTag(
              entry.getKey(), defaultPath, mode, requireGood, maxAgeMs, heartbeat));
    }
    return new TagAllowlistPolicy(declared);
  }

  private Map<String, String> readDesignerTagOutputs() {
    Map<String, String> out = new LinkedHashMap<>();
    Optional<QualifiedValue> raw =
        component.getPropertyTreeOf(PropertyType.props).read("tagOutputs");
    if (raw.isEmpty() || raw.get().getValue() == null) {
      return out;
    }
    JsonObject obj = toJsonObject(raw.get().getValue());
    if (obj == null) {
      return out;
    }
    for (Map.Entry<String, JsonElement> entry : obj.entrySet()) {
      if (entry.getValue() != null && entry.getValue().isJsonPrimitive()) {
        out.put(entry.getKey(), entry.getValue().getAsString().trim());
      }
    }
    return out;
  }

  private static JsonObject toJsonObject(Object raw) {
    if (raw instanceof JsonObject obj) {
      return obj;
    }
    if (raw instanceof String text && !text.isBlank()) {
      try {
        JsonElement parsed = JsonParser.parseString(text);
        return parsed != null && parsed.isJsonObject() ? parsed.getAsJsonObject() : null;
      } catch (Exception ignored) {
        return null;
      }
    }
    return null;
  }

  private static Object extractJavaValue(JsonElement elem) {
    if (elem == null || elem.isJsonNull()) {
      return null;
    }
    if (elem.isJsonPrimitive()) {
      var prim = elem.getAsJsonPrimitive();
      if (prim.isBoolean()) {
        return prim.getAsBoolean();
      }
      if (prim.isNumber()) {
        return prim.getAsNumber();
      }
      return prim.getAsString();
    }
    return elem.toString();
  }
}
