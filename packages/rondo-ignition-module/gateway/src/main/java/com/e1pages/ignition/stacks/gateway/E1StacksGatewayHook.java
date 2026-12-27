package com.e1pages.ignition.stacks.gateway;

import com.e1pages.ignition.stacks.common.E1StackPlayerDescriptor;
import com.e1pages.ignition.stacks.common.E1StacksModule;
import com.e1pages.ignition.stacks.common.TagAllowlistPolicy;
import com.e1pages.ignition.stacks.common.TagAllowlistPolicy.DeclaredTag;
import com.e1pages.ignition.stacks.common.TagAllowlistPolicy.TagMode;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.licensing.LicenseState;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.ignition.common.tags.model.TagPath;
import com.inductiveautomation.ignition.common.tags.paths.parser.TagPathParser;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.gateway.dataroutes.AccessControlStrategy;
import com.inductiveautomation.ignition.gateway.dataroutes.HttpMethod;
import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.ignition.gateway.dataroutes.RouteAccess;
import com.inductiveautomation.ignition.gateway.dataroutes.RouteGroup;
import com.inductiveautomation.ignition.gateway.model.AbstractGatewayModuleHook;
import com.inductiveautomation.ignition.gateway.model.GatewayContext;
import com.inductiveautomation.ignition.gateway.secrets.Plaintext;
import com.inductiveautomation.ignition.gateway.secrets.SecretProviderManager;
import com.inductiveautomation.perspective.common.api.ComponentRegistry;
import com.inductiveautomation.perspective.gateway.api.ComponentModelDelegateRegistry;
import com.inductiveautomation.perspective.gateway.api.PerspectiveContext;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.TimeUnit;

/**
 * Ignition 8.3 Gateway module hook for E1 Stacks Perspective. Mounts {@code /data/e1-stacks/*}
 * DataRoutes, serves the bundled Remix 3 Perspective player at {@code /res/e1-stacks/*}, and
 * registers {@code e1.stacks.player} + its {@link E1StackPlayerModelDelegate}.
 */
public final class E1StacksGatewayHook extends AbstractGatewayModuleHook {

  private static final LoggerEx LOG = LoggerEx.newBuilder().build(E1StacksGatewayHook.class);

  private GatewayContext gatewayContext;
  private PerspectiveContext perspectiveContext;
  private CheckpointStore checkpointStore;
  private AisSessionVault sessionVault;
  private ProfileRegistry profileRegistry;
  private TagAllowlistPolicy gatewayTagPolicy;
  private E1StacksRouteCore routeCore;

  @Override
  public void setup(GatewayContext context) {
    this.gatewayContext = context;
    Path dataDir = context.getSystemManager().getDataDir().toPath().resolve(E1StacksModule.URL_ALIAS);
    Path moduleConfigDir = context.getSystemManager().getModuleConfigDir(E1StacksModule.MODULE_ID);
    Path profilesFile = moduleConfigDir.resolve("profiles.json");
    Path trustFile = moduleConfigDir.resolve("trust.json");
    this.gatewayTagPolicy = loadTagPolicy(profilesFile);
    this.checkpointStore = new CheckpointStore(dataDir.resolve("checkpoints.db"));
    this.sessionVault = new AisSessionVault();
    this.profileRegistry = new ProfileRegistry(profilesFile);
    AisProxyClient.SecretResolver secretResolver = buildIgnitionSecretResolver(context);
    AisProxyClient proxyClient = new AisProxyClient(sessionVault, checkpointStore, secretResolver);
    this.routeCore =
        new E1StacksRouteCore(
            profileRegistry,
            proxyClient,
            checkpointStore,
            "8.3",
            trustFile,
            gatewayTagPolicy,
            paths -> readTagQualities(context.getTagManager(), paths),
            sessionVault);
    LOG.info("Initialized E1 Stacks Gateway services (SQLite WAL+FULL + SecretProvider ready).");
  }

  /**
   * Gateway-wide mutation requirements come from the top-level StackSpec-style "tags" object
   * alongside "profiles" in profiles.json. Neither paths nor quality come from the HTTP caller.
   * Fails closed when profiles.json or its "tags" section is missing (an explicit empty "tags": {}
   * is required for stations without PLC tag gates).
   */
  static TagAllowlistPolicy loadTagPolicy(Path profilesFile) {
    if (Files.notExists(profilesFile)) {
      return TagAllowlistPolicy.unconfigured(
          "Gateway profiles.json was not found at " + profilesFile + ".");
    }
    JsonObject config;
    try {
      config = JsonParser.parseString(Files.readString(profilesFile)).getAsJsonObject();
    } catch (IOException ex) {
      throw new IllegalStateException("Cannot load Gateway tag policy from " + profilesFile, ex);
    }
    if (!config.has("tags") || !config.get("tags").isJsonObject()) {
      return TagAllowlistPolicy.unconfigured(
          "Gateway profiles.json is missing a 'tags' policy object.");
    }
    Map<String, DeclaredTag> tags = new LinkedHashMap<>();
    for (var entry : config.getAsJsonObject("tags").entrySet()) {
      String key = entry.getKey();
      tags.put(key, parseTag(key, entry.getValue().getAsJsonObject()));
    }
    return new TagAllowlistPolicy(tags);
  }

  private static DeclaredTag parseTag(String key, JsonObject spec) {
    TagMode mode =
        switch (spec.has("mode") ? spec.get("mode").getAsString() : "read") {
          case "read" -> TagMode.READ;
          case "write" -> TagMode.WRITE;
          default -> throw new IllegalArgumentException("Invalid tag mode for " + key);
        };
    JsonElement required = spec.get("requireGoodQuality");
    if (required != null
        && (!required.isJsonPrimitive() || !required.getAsJsonPrimitive().isBoolean())) {
      throw new IllegalArgumentException("Invalid requireGoodQuality for " + key);
    }
    JsonElement path = spec.get("defaultPath");
    if (path != null && (!path.isJsonPrimitive() || !path.getAsJsonPrimitive().isString())) {
      throw new IllegalArgumentException("Invalid defaultPath for " + key);
    }
    JsonElement maxAgeElem = spec.get("maxAgeMs");
    long maxAgeMs = 0L;
    if (maxAgeElem != null) {
      if (!maxAgeElem.isJsonPrimitive() || !maxAgeElem.getAsJsonPrimitive().isNumber()) {
        throw new IllegalArgumentException("Invalid maxAgeMs for " + key);
      }
      maxAgeMs = maxAgeElem.getAsLong();
    }
    JsonElement hbElem = spec.get("heartbeat");
    if (hbElem != null
        && (!hbElem.isJsonPrimitive() || !hbElem.getAsJsonPrimitive().isBoolean())) {
      throw new IllegalArgumentException("Invalid heartbeat flag for " + key);
    }
    return new DeclaredTag(
        key,
        path == null ? "" : path.getAsString(),
        mode,
        required == null || required.getAsBoolean(),
        maxAgeMs,
        hbElem != null && hbElem.getAsBoolean());
  }

  static Map<String, Object> readTagQualities(TagManager manager, Map<String, String> pathsByKey)
      throws Exception {
    List<String> keys = List.copyOf(pathsByKey.keySet());
    List<TagPath> paths = new ArrayList<>();
    for (String key : keys) {
      String path = pathsByKey.get(key);
      if (path.isBlank()) {
        throw new IllegalArgumentException("Missing Gateway tag path for " + key);
      }
      paths.add(TagPathParser.parse(path));
    }
    List<QualifiedValue> values = manager.readAsync(paths).get(5, TimeUnit.SECONDS);
    if (values.size() != keys.size()) {
      throw new IOException("Incomplete Gateway PLC tag read.");
    }
    Map<String, Object> qualities = new LinkedHashMap<>();
    for (int i = 0; i < keys.size(); i++) {
      QualifiedValue value = values.get(i);
      var quality = value == null ? null : value.getQuality();
      if (quality != null) {
        long timestampMs = value.getTimestamp() != null ? value.getTimestamp().getTime() : 0L;
        Object qualityToken =
            quality.getCode() == 192 && "Good".equalsIgnoreCase(quality.getName())
                ? 192
                : (quality.getName() != null && !quality.getName().isBlank()
                    ? quality.getName()
                    : quality.getCode());
        qualities.put(
            keys.get(i),
            new TagAllowlistPolicy.TagReading(qualityToken, timestampMs, value.getValue()));
      }
    }
    return qualities;
  }

  private static AisProxyClient.SecretResolver buildIgnitionSecretResolver(GatewayContext context) {
    return (providerName, secretName) -> {
      if (providerName == null
          || providerName.isBlank()
          || secretName == null
          || secretName.isBlank()) {
        return Optional.empty();
      }
      SecretProviderManager manager = context.getSecretProviderManager();
      if (manager == null) {
        return Optional.empty();
      }
      return manager
          .getProvider(providerName.trim())
          .flatMap(
              provider -> {
                try (Plaintext plaintext = provider.read(secretName.trim())) {
                  String secret = plaintext != null ? plaintext.getAsString() : "";
                  return secret != null && !secret.isBlank()
                      ? Optional.of(secret)
                      : Optional.empty();
                } catch (Exception ex) {
                  LOG.warnf(
                      "Failed resolving Ignition secret '%s/%s': %s",
                      providerName, secretName, ex.getMessage());
                  return Optional.empty();
                }
              });
    };
  }

  @Override
  public void startup(LicenseState activationState) {
    this.perspectiveContext = PerspectiveContext.get(gatewayContext);
    if (perspectiveContext != null) {
      ComponentRegistry registry = perspectiveContext.getComponentRegistry();
      if (registry != null) {
        registry.registerComponent(E1StackPlayerDescriptor.DESCRIPTOR);
      }
      ComponentModelDelegateRegistry delegates =
          perspectiveContext.getComponentModelDelegateRegistry();
      if (delegates != null) {
        delegates.register(
            E1StackPlayerDescriptor.COMPONENT_ID,
            component ->
                new E1StackPlayerModelDelegate(
                    component, gatewayContext, sessionVault, gatewayTagPolicy, checkpointStore));
      }
      LOG.info("Registered e1.stacks.player component & model delegate in Perspective.");
    }
  }

  @Override
  public void shutdown() {
    if (perspectiveContext != null) {
      ComponentModelDelegateRegistry delegates =
          perspectiveContext.getComponentModelDelegateRegistry();
      if (delegates != null) {
        delegates.remove(E1StackPlayerDescriptor.COMPONENT_ID);
      }
      ComponentRegistry registry = perspectiveContext.getComponentRegistry();
      if (registry != null) {
        registry.removeComponent(E1StackPlayerDescriptor.COMPONENT_ID);
      }
    }
    if (sessionVault != null) {
      sessionVault.clear();
    }
    if (checkpointStore != null) {
      checkpointStore.close();
    }
    LOG.info("E1 Stacks Gateway hook shut down cleanly.");
  }

  @Override
  public Optional<String> getMountPathAlias() {
    return Optional.of(E1StacksModule.URL_ALIAS);
  }

  @Override
  public Optional<String> getMountedResourceFolder() {
    return Optional.of("mounted");
  }

  @Override
  public boolean isFreeModule() {
    return true;
  }

  @Override
  public void mountRouteHandlers(RouteGroup routes) {
    AccessControlStrategy authenticatedSession =
        reqCtx -> {
          HttpServletRequest servletReq = reqCtx.getRequest();
          boolean hasSession =
              servletReq != null
                  && (servletReq.getSession(false) != null || servletReq.getUserPrincipal() != null);
          return hasSession ? RouteAccess.GRANTED : RouteAccess.UNAUTHORIZED;
        };

    routes
        .newRoute("/ais/invoke")
        .method(HttpMethod.POST)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler((ctx, res) -> dispatch(ctx, res, req -> routeCore.handleInvoke(req)))
        .mount();

    routes
        .newRoute("/ais/invoke-files")
        .method(HttpMethod.POST)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler(
            (ctx, res) -> {
              HttpServletRequest servletReq = ctx.getRequest();
              String contentType = servletReq != null ? servletReq.getContentType() : "";
              byte[] rawBytes =
                  servletReq != null ? servletReq.getInputStream().readAllBytes() : new byte[0];
              String requestPart =
                  E1StacksRouteCore.parseSingleRequestMultipartPart(contentType, rawBytes)
                      .orElseGet(() -> extractMultipartRequestJson(rawBytes));
              E1StacksRouteCore.HttpReq req = toCoreRequest(ctx, sessionVault, false);
              E1StacksRouteCore.HttpRes reply =
                  routeCore.handleInvokeFiles(req, requestPart, contentType, rawBytes);
              res.setStatus(reply.statusCode());
              return reply.bodyJson();
            })
        .mount();

    routes
        .newRoute("/plc-acks/:station")
        .method(HttpMethod.GET)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler(
            (ctx, res) ->
                dispatch(
                    ctx,
                    res,
                    req -> routeCore.handleListPendingPlcAcks(req, ctx.getParameter("station"))))
        .mount();

    routes
        .newRoute("/ais/reauth")
        .method(HttpMethod.POST)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler((ctx, res) -> dispatch(ctx, res, req -> routeCore.handleReauth(req)))
        .mount();

    routes
        .newRoute("/checkpoints/:station")
        .method(HttpMethod.GET)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler(
            (ctx, res) ->
                dispatch(
                    ctx,
                    res,
                    req -> {
                      HttpServletRequest servletReq = ctx.getRequest();
                      String prefix = servletReq != null ? servletReq.getParameter("prefix") : "";
                      return routeCore.handleListCheckpoints(
                          req, ctx.getParameter("station"), prefix);
                    }))
        .mount();

    routes
        .newRoute("/checkpoints/:station/:key")
        .method(HttpMethod.GET)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler(
            (ctx, res) ->
                dispatch(
                    ctx,
                    res,
                    req ->
                        routeCore.handleGetCheckpoint(
                            req, ctx.getParameter("station"), ctx.getParameter("key"))))
        .mount();

    routes
        .newRoute("/checkpoints/:station/:key")
        .method(HttpMethod.PUT)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler(
            (ctx, res) ->
                dispatch(
                    ctx,
                    res,
                    req ->
                        routeCore.handlePutCheckpoint(
                            req, ctx.getParameter("station"), ctx.getParameter("key"))))
        .mount();

    routes
        .newRoute("/checkpoints/:station/:key")
        .method(HttpMethod.DELETE)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler(
            (ctx, res) ->
                dispatch(
                    ctx,
                    res,
                    req -> {
                      HttpServletRequest servletReq = ctx.getRequest();
                      String expectedRevision =
                          servletReq != null ? servletReq.getParameter("expectedRevision") : "";
                      return routeCore.handleDeleteCheckpoint(
                          req,
                          ctx.getParameter("station"),
                          ctx.getParameter("key"),
                          expectedRevision);
                    }))
        .mount();

    routes
        .newRoute("/locks/:station/:name")
        .method(HttpMethod.POST)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler(
            (ctx, res) ->
                dispatch(
                    ctx,
                    res,
                    req ->
                        routeCore.handleAcquireLock(
                            req, ctx.getParameter("station"), ctx.getParameter("name"))))
        .mount();

    routes
        .newRoute("/locks/:station/:name/renew")
        .method(HttpMethod.POST)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler(
            (ctx, res) ->
                dispatch(
                    ctx,
                    res,
                    req ->
                        routeCore.handleRenewLock(
                            req, ctx.getParameter("station"), ctx.getParameter("name"))))
        .mount();

    routes
        .newRoute("/locks/:station/:name")
        .method(HttpMethod.DELETE)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler(
            (ctx, res) ->
                dispatch(
                    ctx,
                    res,
                    req -> {
                      HttpServletRequest servletReq = ctx.getRequest();
                      String ownerId = servletReq != null ? servletReq.getParameter("ownerId") : "";
                      String fenceToken =
                          servletReq != null ? servletReq.getParameter("fenceToken") : "";
                      return routeCore.handleReleaseLock(
                          req,
                          ctx.getParameter("station"),
                          ctx.getParameter("name"),
                          ownerId,
                          fenceToken);
                    }))
        .mount();

    routes
        .newRoute("/stations/:station/fence")
        .method(HttpMethod.POST)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler(
            (ctx, res) ->
                dispatch(
                    ctx,
                    res,
                    req -> routeCore.handleAcquireStationFence(req, ctx.getParameter("station"))))
        .mount();

    routes
        .newRoute("/stations/:station/force-unlock")
        .method(HttpMethod.POST)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler(
            (ctx, res) ->
                dispatch(
                    ctx,
                    res,
                    req -> routeCore.handleForceUnlockStation(req, ctx.getParameter("station"))))
        .mount();

    routes
        .newRoute("/catalog")
        .method(HttpMethod.GET)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler(
            (ctx, res) ->
                dispatch(
                    ctx,
                    res,
                    req -> {
                      HttpServletRequest servletReq = ctx.getRequest();
                      String profile = servletReq != null ? servletReq.getParameter("profile") : "";
                      String role = servletReq != null ? servletReq.getParameter("role") : "";
                      return routeCore.handleCatalog(req, profile, role);
                    }))
        .mount();

    routes
        .newRoute("/health")
        .method(HttpMethod.GET)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler(
            (ctx, res) ->
                dispatch(
                    ctx,
                    res,
                    req -> {
                      HttpServletRequest servletReq = ctx.getRequest();
                      String profile = servletReq != null ? servletReq.getParameter("profile") : "";
                      return routeCore.handleHealth(req, profile);
                    }))
        .mount();

    routes
        .newRoute("/trust")
        .method(HttpMethod.GET)
        .type(RouteGroup.TYPE_JSON)
        .accessControl(authenticatedSession)
        .handler((ctx, res) -> dispatch(ctx, res, req -> routeCore.handleTrustConfig(req)))
        .mount();
  }

  @FunctionalInterface
  private interface CoreHandler {
    E1StacksRouteCore.HttpRes handle(E1StacksRouteCore.HttpReq req);
  }

  private Object dispatch(
      RequestContext ctx, HttpServletResponse res, CoreHandler handler) throws IOException {
    E1StacksRouteCore.HttpReq req = toCoreRequest(ctx, sessionVault, true);
    E1StacksRouteCore.HttpRes reply = handler.handle(req);
    res.setStatus(reply.statusCode());
    return reply.bodyJson();
  }

  static String extractMultipartRequestJson(byte[] rawBytes) {
    if (rawBytes == null || rawBytes.length == 0) {
      return "{}";
    }
    String raw = new String(rawBytes, java.nio.charset.StandardCharsets.UTF_8);
    int marker = raw.indexOf("name=\"request\"");
    if (marker < 0) {
      return "{}";
    }
    int bodyStart = raw.indexOf("\r\n\r\n", marker);
    int sepLen = 4;
    if (bodyStart < 0) {
      bodyStart = raw.indexOf("\n\n", marker);
      sepLen = 2;
    }
    if (bodyStart < 0) {
      return "{}";
    }
    int jsonStart = bodyStart + sepLen;
    int nextBoundary = raw.indexOf("\r\n--", jsonStart);
    if (nextBoundary < 0) {
      nextBoundary = raw.indexOf("\n--", jsonStart);
    }
    String slice =
        nextBoundary > jsonStart ? raw.substring(jsonStart, nextBoundary) : raw.substring(jsonStart);
    return slice.trim().isEmpty() ? "{}" : slice.trim();
  }

  private static String headerOrEmpty(HttpServletRequest req, String name) {
    if (req == null) {
      return "";
    }
    String val = req.getHeader(name);
    return val != null ? val.trim() : "";
  }

  private static E1StacksRouteCore.HttpReq toCoreRequest(
      RequestContext ctx, AisSessionVault sessionVault, boolean readBody) throws IOException {
    HttpServletRequest servletReq = ctx.getRequest();
    HttpSession session = servletReq != null ? servletReq.getSession(false) : null;
    boolean authenticated =
        servletReq != null && (session != null || servletReq.getUserPrincipal() != null);
    String userId =
        servletReq != null && servletReq.getUserPrincipal() != null
            ? servletReq.getUserPrincipal().getName().trim()
            : (ctx.getActor() != null ? ctx.getActor().trim() : "");
    String perspectiveToken = headerOrEmpty(servletReq, "X-E1-Perspective-Token");
    String sessionId = "";
    if (!perspectiveToken.isEmpty()) {
      Optional<AisSessionVault.PerspectiveSessionBinding> bound =
          sessionVault != null
              ? sessionVault.resolvePerspectiveSessionToken(perspectiveToken)
              : Optional.empty();
      if (bound.isEmpty()) {
        authenticated = false;
      } else {
        AisSessionVault.PerspectiveSessionBinding binding = bound.get();
        if (!userId.isEmpty()
            && !binding.userId().isEmpty()
            && !userId.equalsIgnoreCase(binding.userId())) {
          authenticated = false;
        } else {
          sessionId = binding.perspectiveSessionId();
          if (userId.isEmpty() && !binding.userId().isEmpty()) {
            userId = binding.userId();
          }
        }
      }
    } else if (session != null && session.getId() != null && !session.getId().isBlank()) {
      sessionId = session.getId().trim();
    } else if (!userId.isEmpty()) {
      sessionId = "principal:" + userId;
    } else {
      authenticated = false;
    }
    String authHeader = headerOrEmpty(servletReq, "Authorization");
    String oidcBearer =
        authHeader.regionMatches(true, 0, "Bearer ", 0, 7)
            ? authHeader.substring(7).trim()
            : "";
    if (oidcBearer.isEmpty() && sessionVault != null) {
      oidcBearer = sessionVault.getOidcBearer(sessionId, userId).orElse("");
    }
    String csrfHeader = servletReq != null ? servletReq.getHeader("X-CSRF-Token") : null;
    String expectedCsrf = readCsrfCookie(servletReq);
    String profileHeader = headerOrEmpty(servletReq, "X-E1-Connection-Profile");
    String stationHeader = headerOrEmpty(servletReq, "X-E1-Station-Key");
    String lockNameHeader = headerOrEmpty(servletReq, "X-E1-Lock-Name");
    String lockFenceHeader = headerOrEmpty(servletReq, "X-E1-Lock-Fence");
    String lockOwnerHeader = headerOrEmpty(servletReq, "X-E1-Lock-Owner");
    String scopeKeyHeader = headerOrEmpty(servletReq, "X-E1-Scope-Key");
    String attemptIdHeader = headerOrEmpty(servletReq, "X-E1-Attempt-Id");
    String revisionHeader = headerOrEmpty(servletReq, "X-E1-Revision");
    String expectedRevisionHeader = headerOrEmpty(servletReq, "X-E1-Expected-Revision");
    String body =
        readBody && (ctx.getMethod() == HttpMethod.POST || ctx.getMethod() == HttpMethod.PUT)
            ? ctx.readBody()
            : "";
    String environment = "";
    String role = "";
    if (authenticated && sessionVault != null) {
      var cached = sessionVault.get(sessionId, profileHeader.isBlank() ? "default" : profileHeader);
      if (cached.isPresent()) {
        if (userId.isEmpty()) {
          userId = cached.get().userId();
        }
        environment = cached.get().environment();
        role = cached.get().role();
      }
    }
    AisProxyClient.CallerAuth caller =
        authenticated
            ? new AisProxyClient.CallerAuth(sessionId, userId, oidcBearer, environment, role)
            : null;
    return new E1StacksRouteCore.HttpReq(
        ctx.getMethod().name(),
        profileHeader,
        stationHeader,
        csrfHeader,
        expectedCsrf,
        authenticated,
        caller,
        body,
        lockNameHeader,
        lockFenceHeader,
        lockOwnerHeader,
        scopeKeyHeader,
        attemptIdHeader,
        revisionHeader,
        expectedRevisionHeader,
        perspectiveToken);
  }

  private static String readCsrfCookie(HttpServletRequest req) {
    if (req == null || req.getCookies() == null) {
      return "";
    }
    for (Cookie cookie : req.getCookies()) {
      String name = cookie.getName();
      if ("XSRF-TOKEN".equals(name)
          || "CSRF-TOKEN".equals(name)
          || "ignition-csrf-token".equals(name)) {
        return cookie.getValue();
      }
    }
    return "";
  }
}
