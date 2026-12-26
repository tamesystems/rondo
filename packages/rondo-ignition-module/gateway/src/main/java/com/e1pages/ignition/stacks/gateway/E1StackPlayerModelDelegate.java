package com.e1pages.ignition.stacks.gateway;

import com.e1pages.ignition.stacks.common.TagAllowlistPolicy;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.tags.model.TagPath;
import com.inductiveautomation.ignition.common.tags.paths.parser.TagPathParser;
import com.inductiveautomation.ignition.gateway.model.GatewayContext;
import com.inductiveautomation.perspective.common.api.PropertyType;
import com.inductiveautomation.perspective.gateway.api.Component;
import com.inductiveautomation.perspective.gateway.api.ComponentModelDelegate;
import com.inductiveautomation.perspective.gateway.api.Session;
import com.inductiveautomation.perspective.gateway.api.WebAuthStatus;
import com.inductiveautomation.perspective.gateway.messages.EventFiredMsg;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Perspective {@link ComponentModelDelegate} for {@code e1.stacks.player}. Enforces {@link
 * TagAllowlistPolicy} before forwarding {@code writeTag} actions from the browser runtime to
 * Ignition's {@code GatewayTagManager}.
 */
public final class E1StackPlayerModelDelegate extends ComponentModelDelegate {

  private final GatewayContext gatewayContext;
  private final AisSessionVault sessionVault;
  private volatile String boundSessionId = "";
  private volatile String boundUserId = "";

  public E1StackPlayerModelDelegate(
      Component component, GatewayContext gatewayContext, AisSessionVault sessionVault) {
    super(component);
    this.gatewayContext = gatewayContext;
    this.sessionVault = sessionVault;
  }

  public E1StackPlayerModelDelegate(Component component, GatewayContext gatewayContext) {
    this(component, gatewayContext, null);
  }

  @Override
  protected void onStartup() {
    log.debugf("Starting E1StackPlayerModelDelegate for %s", component.getComponentAddressPath());
    bindPerspectiveOidcToken();
  }

  @Override
  protected void onShutdown() {
    if (sessionVault != null) {
      sessionVault.invalidateOidcBearer(boundSessionId);
      if (!boundUserId.isEmpty()) {
        sessionVault.invalidateOidcBearer("user:" + boundUserId);
      }
    }
    log.debugf("Shutting down E1StackPlayerModelDelegate for %s", component.getComponentAddressPath());
  }

  private void bindPerspectiveOidcToken() {
    if (sessionVault == null) {
      return;
    }
    try {
      Session session = component.getSession();
      if (session == null) {
        return;
      }
      String sessionId = session.getSessionId() != null ? session.getSessionId().toString() : "";
      this.boundSessionId = sessionId;
      WebAuthStatus authStatus = session.getWebAuthStatus();
      String userId = "";
      String bearer = "";
      if (authStatus != null) {
        if (authStatus.getUser().isPresent()) {
          userId = authStatus.getUser().get().getUserName();
        }
        JsonObject attrs = authStatus.getIdpAttributes();
        bearer = readFirstTokenField(attrs);
      }
      if (bearer.isEmpty()) {
        Optional<QualifiedValue> authProp =
            session.getPropertyTreeOf(PropertyType.props).read("auth");
        if (authProp.isPresent() && authProp.get().getValue() != null) {
          JsonObject authObj = toJsonObject(authProp.get().getValue());
          bearer = readFirstTokenField(authObj);
        }
      }
      this.boundUserId = userId != null ? userId.trim() : "";
      if (!bearer.isEmpty()) {
        sessionVault.putOidcBearer(sessionId, bearer);
        if (!this.boundUserId.isEmpty()) {
          sessionVault.putOidcBearer("user:" + this.boundUserId, bearer);
        }
      }
    } catch (Exception ex) {
      log.debugf("Could not inspect Perspective session OIDC attributes: %s", ex.getMessage());
    }
  }

  private static String readFirstTokenField(JsonObject obj) {
    if (obj == null) {
      return "";
    }
    String[] keys = {"access_token", "accessToken", "id_token", "idToken", "token"};
    for (String key : keys) {
      if (obj.has(key) && obj.get(key).isJsonPrimitive()) {
        String val = obj.get(key).getAsString().trim();
        if (!val.isEmpty()) {
          return val;
        }
      }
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
    String tagKey =
        payload != null && payload.has("tagKey") && !payload.get("tagKey").isJsonNull()
            ? payload.get("tagKey").getAsString().trim()
            : "";
    Object value = extractJavaValue(payload != null ? payload.get("value") : null);
    String requestId =
        payload != null
                && payload.has("requestId")
                && !payload.get("requestId").isJsonNull()
            ? payload.get("requestId").getAsString().trim()
            : "";

    String claimedTagPath =
        payload != null
                && payload.has("tagPath")
                && !payload.get("tagPath").isJsonNull()
            ? payload.get("tagPath").getAsString().trim()
            : "";

    TagAllowlistPolicy policy = buildPolicyFromComponentProps();
    Map<String, String> designerOutputs = readDesignerTagOutputs();
    TagAllowlistPolicy.Decision decision =
        policy.authorizeWrite(tagKey, designerOutputs, claimedTagPath);
    if (!decision.allowed()) {
      log.warnf("Blocked Perspective writeTag for '%s': %s", tagKey, decision.reason());
      JsonObject error = new JsonObject();
      error.addProperty("tagKey", tagKey);
      error.addProperty("ok", false);
      if (!requestId.isEmpty()) {
        error.addProperty("requestId", requestId);
      }
      error.addProperty("reason", decision.reason());
      fireEvent("onTagWriteRejected", error);
      return;
    }

    try {
      TagPath parsedPath = TagPathParser.parse(decision.resolvedTagPath());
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
                boolean ok =
                    err == null
                        && codes != null
                        && !codes.isEmpty()
                        && codes.get(0) != null
                        && codes.get(0).isGood();
                result.addProperty("ok", ok);
                if (err != null) {
                  result.addProperty("reason", err.getMessage());
                } else if (!ok && codes != null && !codes.isEmpty() && codes.get(0) != null) {
                  result.addProperty("reason", codes.get(0).getName());
                }
                fireEvent("onTagWriteResult", result);
              });
    } catch (Exception ex) {
      log.errorf("Failed parsing or writing Ignition tag path '%s'", decision.resolvedTagPath(), ex);
      JsonObject error = new JsonObject();
      error.addProperty("tagKey", tagKey);
      error.addProperty("ok", false);
      if (!requestId.isEmpty()) {
        error.addProperty("requestId", requestId);
      }
      error.addProperty("reason", ex.getMessage());
      fireEvent("onTagWriteRejected", error);
    }
  }

  private TagAllowlistPolicy buildPolicyFromComponentProps() {
    Map<String, TagAllowlistPolicy.DeclaredTag> declared = new LinkedHashMap<>();
    Optional<QualifiedValue> rawSpec =
        component.getPropertyTreeOf(PropertyType.props).read("bakedSpec");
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
      declared.put(
          entry.getKey(),
          new TagAllowlistPolicy.DeclaredTag(entry.getKey(), defaultPath, mode, requireGood));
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
