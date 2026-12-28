package com.e1pages.ignition.stacks.gateway;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.e1pages.ignition.stacks.common.ConnectionProfileConfig;
import com.e1pages.ignition.stacks.common.TagAllowlistPolicy;
import com.e1pages.ignition.stacks.common.TagAllowlistPolicy.DeclaredTag;
import com.e1pages.ignition.stacks.common.TagAllowlistPolicy.TagMode;
import com.inductiveautomation.ignition.common.gson.Gson;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.model.values.BasicQualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.ignition.common.tags.paths.parser.TagPathParser;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.lang.reflect.Proxy;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;

final class GatewaySafetyIntegrationTest {

  private static final Gson GSON = new Gson();

  @TempDir Path tempDir;

  private HttpServer mockAis;
  private CheckpointStore checkpointStore;
  private AisSessionVault sessionVault;
  private E1StacksRouteCore routeCore;
  private ProfileRegistry registry;
  private AisProxyClient proxy;
  private final AtomicInteger aisCalls = new AtomicInteger(0);
  private final AtomicReference<String> observedCheckpointMidFlight = new AtomicReference<>("");
  private volatile int nextStatus = 200;
  private volatile String nextBody = "{\"jde__status\":\"SUCCESS\",\"orderNumber\":\"240118\"}";

  private record TestLease(String lockName, String ownerId, String fenceToken) {}

  @BeforeEach
  void setUp() throws IOException {
    Path dbFile = tempDir.resolve("checkpoints.db");
    checkpointStore = new CheckpointStore(dbFile);
    sessionVault = new AisSessionVault();

    mockAis = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    mockAis.createContext(
        "/jderest/orchestrator/",
        exchange -> {
          aisCalls.incrementAndGet();
          Optional<String> mid =
              checkpointStore.getCheckpoint("line-1", "e1-stacks.pending.wo-complete");
          observedCheckpointMidFlight.set(mid.orElse(""));
          byte[] bytes = nextBody.getBytes(StandardCharsets.UTF_8);
          exchange.getResponseHeaders().add("Content-Type", "application/json");
          exchange.sendResponseHeaders(nextStatus, bytes.length);
          exchange.getResponseBody().write(bytes);
          exchange.close();
        });
    mockAis.createContext(
        "/jderest/v2/dataservice",
        exchange -> {
          aisCalls.incrementAndGet();
          byte[] bytes = "{\"fs_DATABROWSE_F4101\":{}}".getBytes(StandardCharsets.UTF_8);
          exchange.getResponseHeaders().add("Content-Type", "application/json");
          exchange.sendResponseHeaders(200, bytes.length);
          exchange.getResponseBody().write(bytes);
          exchange.close();
        });
    mockAis.createContext(
        "/jderest/v2/formservice",
        exchange -> {
          aisCalls.incrementAndGet();
          byte[] bytes = "{\"fs_P4101\":{}}".getBytes(StandardCharsets.UTF_8);
          exchange.getResponseHeaders().add("Content-Type", "application/json");
          exchange.sendResponseHeaders(200, bytes.length);
          exchange.getResponseBody().write(bytes);
          exchange.close();
        });
    mockAis.createContext(
        "/jderest/v2/tokenrequest",
        exchange -> {
          String reply =
              "{\"username\":\"JDE_OP\",\"environment\":\"JDV920\",\"role\":\"*ALL\",\"userInfo\":{\"token\":\"SECRET_AIS_TOKEN_999\"}}";
          byte[] bytes = reply.getBytes(StandardCharsets.UTF_8);
          exchange.getResponseHeaders().add("Content-Type", "application/json");
          exchange.sendResponseHeaders(200, bytes.length);
          exchange.getResponseBody().write(bytes);
          exchange.close();
        });
    mockAis.createContext(
        "/jderest/v2/defaultconfig",
        exchange -> {
          byte[] bytes = "{\"capabilityList\":[]}".getBytes(StandardCharsets.UTF_8);
          exchange.getResponseHeaders().add("Content-Type", "application/json");
          exchange.sendResponseHeaders(200, bytes.length);
          exchange.getResponseBody().write(bytes);
          exchange.close();
        });
    mockAis.start();

    String baseUrl = "http://127.0.0.1:" + mockAis.getAddress().getPort();
    ConnectionProfileConfig profile =
        new ConnectionProfileConfig(
            "default",
            baseUrl,
            ConnectionProfileConfig.AuthMode.TOKEN,
            "",
            "",
            5_000,
            4_096,
            true,
            "ORCH_,E1STACKS_",
            "",
            List.of("ORCH_LOOKUP", "ORCH_WO_QUERY"));
    registry = new ProfileRegistry(Map.of("default", profile));
    proxy = new AisProxyClient(sessionVault, checkpointStore, null);
    routeCore = new E1StacksRouteCore(registry, proxy, checkpointStore, "8.3.11");
  }

  @AfterEach
  void tearDown() {
    if (mockAis != null) {
      mockAis.stop(0);
    }
    if (checkpointStore != null) {
      checkpointStore.close();
    }
  }

  private E1StacksRouteCore.HttpReq authedReq(String method, String csrf, String body) {
    return authedReqForSession("sess-1", method, csrf, body, "", "", "");
  }

  private E1StacksRouteCore.HttpReq authedReqForSession(
      String sessionId,
      String method,
      String csrf,
      String body,
      String lockName,
      String lockFence,
      String lockOwner) {
    return new E1StacksRouteCore.HttpReq(
        method,
        "default",
        "line-1",
        csrf,
        "csrf-token-123",
        true,
        new AisProxyClient.CallerAuth(sessionId, "JDE_OP", "", "JDV920", "*ALL"),
        body,
        lockName,
        lockFence,
        lockOwner);
  }

  private TestLease acquireSessionLease(
      String sessionId, String lockName, String scopeKey, String attemptId, String revision) {
    JsonObject body = new JsonObject();
    body.addProperty("ownerId", "client-" + lockName);
    if (!scopeKey.isEmpty()) {
      body.addProperty("scopeKey", scopeKey);
    }
    if (!attemptId.isEmpty()) {
      body.addProperty("attemptId", attemptId);
    }
    if (!revision.isEmpty()) {
      body.addProperty("revision", revision);
    }
    E1StacksRouteCore.HttpRes res =
        routeCore.handleAcquireLock(
            authedReqForSession(sessionId, "POST", "csrf-token-123", GSON.toJson(body), "", "", ""),
            "line-1",
            lockName);
    assertEquals(200, res.statusCode(), "Expected lock acquisition to succeed: " + res.bodyJson());
    JsonObject parsed = JsonParser.parseString(res.bodyJson()).getAsJsonObject();
    if (checkpointStore.getStationFence("line-1").isEmpty()) {
      checkpointStore.tryAcquireStationFence("line-1", sessionId);
    }
    return new TestLease(
        lockName, parsed.get("ownerId").getAsString(), parsed.get("fenceToken").getAsString());
  }

  private String buildPendingJournalJson(String scopeKey, String attemptId, String revision) {
    JsonObject rec = new JsonObject();
    rec.addProperty("schemaVersion", 1);
    rec.addProperty("scopeKey", scopeKey);
    rec.addProperty("attemptId", attemptId);
    rec.addProperty("revision", revision);
    rec.addProperty("status", "pending");
    rec.addProperty("stepIndex", 0);
    rec.add("steps", new JsonArray());
    rec.add("payload", new JsonObject());
    rec.addProperty("createdAtMs", 1_700_000_000_000L);
    rec.addProperty("updatedAtMs", 1_700_000_000_000L);
    return GSON.toJson(rec);
  }

  private E1StacksRouteCore.HttpRes claimPendingCheckpoint(
      String sessionId,
      TestLease lease,
      String scopeKey,
      String attemptId,
      String expectedRevision,
      String nextRevision) {
    String journalJson = buildPendingJournalJson(scopeKey, attemptId, nextRevision);
    JsonObject putBody = new JsonObject();
    putBody.addProperty("value", journalJson);
    if (expectedRevision != null && !expectedRevision.isEmpty()) {
      putBody.addProperty("expectedRevision", expectedRevision);
    }
    putBody.addProperty("nextRevision", nextRevision);
    putBody.addProperty("attemptId", attemptId);
    return routeCore.handlePutCheckpoint(
        authedReqForSession(
            sessionId,
            "PUT",
            "csrf-token-123",
            GSON.toJson(putBody),
            lease.lockName(),
            lease.fenceToken(),
            lease.ownerId()),
        "line-1",
        scopeKey);
  }

  private String buildDurableInvokeBody(
      TestLease lease, String scopeKey, String attemptId, String revision, String orchName) {
    JsonObject body = new JsonObject();
    body.addProperty("kind", "orchestration");
    body.addProperty("mode", "mutation");
    body.addProperty("connectionProfile", "default");
    body.addProperty("stationKey", "line-1");
    body.addProperty("lockName", lease.lockName());
    body.addProperty("lockOwnerId", lease.ownerId());
    body.addProperty("lockFenceToken", lease.fenceToken());
    checkpointStore
        .getStationFence("line-1")
        .ifPresent(f -> body.addProperty("stationFenceGeneration", f.generation()));
    body.addProperty("scopeKey", scopeKey);
    body.addProperty("attemptId", attemptId);
    body.addProperty("revision", revision);
    body.addProperty("name", orchName);
    body.add("payload", new JsonObject());
    return GSON.toJson(body);
  }

  private E1StacksRouteCore.HttpReq prepareTagMutation(E1StacksRouteCore.TagQualityReader reader) {
    TagAllowlistPolicy policy =
        new TagAllowlistPolicy(
            Map.of(
                "weight", new DeclaredTag("weight", "[default]Weight", TagMode.READ, true),
                "speed", new DeclaredTag("speed", "[default]Speed", TagMode.READ, true),
                "display", new DeclaredTag("display", "[default]Display", TagMode.READ, false),
                "ack", new DeclaredTag("ack", "[default]Ack", TagMode.WRITE, true)));
    routeCore =
        new E1StacksRouteCore(registry, proxy, checkpointStore, "8.3.11", null, policy, reader);
    TestLease lease = acquireSessionLease("sess-1", "tag-lock", "scope", "attempt", "");
    assertEquals(
        200, claimPendingCheckpoint("sess-1", lease, "scope", "attempt", null, "rev").statusCode());
    JsonObject body =
        JsonParser.parseString(buildDurableInvokeBody(lease, "scope", "attempt", "rev", "ORCH_POST"))
            .getAsJsonObject();
    // Client-supplied quality must never override the Gateway measurement.
    body.add("tagQualities", GSON.toJsonTree(Map.of("weight", "Good", "speed", "Good")));
    return authedReq("POST", "csrf-token-123", GSON.toJson(body));
  }

  private String assertQualityBlocked(E1StacksRouteCore.HttpReq mutation) {
    E1StacksRouteCore.HttpRes denied = routeCore.handleInvoke(mutation);
    assertEquals(409, denied.statusCode(), denied.bodyJson());
    JsonObject error = JsonParser.parseString(denied.bodyJson()).getAsJsonObject();
    assertEquals("TAG_QUALITY_BLOCKED", error.get("error").getAsString());
    assertTrue(error.get("message").getAsString().contains("PLC tag"));
    assertEquals(0, aisCalls.get());
    assertTrue(checkpointStore.getDispatch("line-1", "scope", "attempt").isEmpty());
    return error.get("message").getAsString();
  }

  @ParameterizedTest
  @NullSource
  @ValueSource(strings = {"Bad_Stale", "Uncertain", "Bad", "unknown", "", "Goodness"})
  void blocksMutationBeforeAdmissionAndAllowsFreshGoodReading(String quality) {
    AtomicReference<Object> weight = new AtomicReference<>(quality);
    E1StacksRouteCore.HttpReq mutation =
        prepareTagMutation(
            paths -> {
              assertEquals(Map.of("weight", "[default]Weight", "speed", "[default]Speed"), paths);
              return weight.get() == null
                  ? Map.of("speed", "Good")
                  : Map.of("weight", weight.get(), "speed", "Good");
            });
    assertQualityBlocked(mutation);
    weight.set(192);
    assertEquals(200, routeCore.handleInvoke(mutation).statusCode());
    assertEquals(1, aisCalls.get());
    assertEquals(
        "completed", checkpointStore.getDispatch("line-1", "scope", "attempt").orElseThrow().status());
  }

  @Test
  void readerFailureBlocksMutationsButReadOnlyInvokesSkipTagReads() {
    AtomicInteger reads = new AtomicInteger();
    E1StacksRouteCore.HttpReq mutation =
        prepareTagMutation(
            paths -> {
              reads.incrementAndGet();
              throw new IOException("PLC offline");
            });
    assertTrue(assertQualityBlocked(mutation).contains("could not read PLC tag quality"));
    assertEquals(1, reads.get());
    var read =
        authedReq(
            "POST",
            "csrf-token-123",
            """
            {"kind":"orchestration","name":"ORCH_LOOKUP","mode":"read"}
            """);
    assertEquals(200, routeCore.handleInvoke(read).statusCode());
    assertEquals(1, reads.get());
    assertEquals(1, aisCalls.get());
  }

  @Test
  void untrustedCallerReadModeCannotBypassTagQualityOrDurableAdmissionForMutatingOrchestrations()
      throws IOException {
    AtomicInteger tagReads = new AtomicInteger();
    AtomicReference<String> weightQuality = new AtomicReference<>("Bad_Stale");
    prepareTagMutation(
        paths -> {
          tagReads.incrementAndGet();
          return Map.of("weight", weightQuality.get(), "speed", "Good");
        });
    long fenceGen = checkpointStore.getStationFence("line-1").orElseThrow().generation();
    E1StacksRouteCore.HttpReq unfencedDisguisedMutation =
        authedReq(
            "POST",
            "csrf-token-123",
            """
            {"kind":"orchestration","name":"ORCH_WO_COMPLETE","mode":"read","payload":{"WorkOrder":"480102"}}
            """);
    E1StacksRouteCore.HttpRes fenceBlocked = routeCore.handleInvoke(unfencedDisguisedMutation);
    assertEquals(409, fenceBlocked.statusCode(), fenceBlocked.bodyJson());
    assertTrue(fenceBlocked.bodyJson().contains("STALE_FENCE_TOKEN"));
    assertEquals(0, tagReads.get());
    assertEquals(0, aisCalls.get());

    E1StacksRouteCore.HttpReq disguisedMutation =
        authedReq(
            "POST",
            "csrf-token-123",
            """
            {"kind":"orchestration","name":"ORCH_WO_COMPLETE","mode":"read","stationFenceGeneration":%d,"payload":{"WorkOrder":"480102"}}
            """
                .formatted(fenceGen));
    E1StacksRouteCore.HttpRes tagBlocked = routeCore.handleInvoke(disguisedMutation);
    assertEquals(409, tagBlocked.statusCode(), tagBlocked.bodyJson());
    assertTrue(tagBlocked.bodyJson().contains("TAG_QUALITY_BLOCKED"));
    assertEquals(1, tagReads.get());
    assertEquals(0, aisCalls.get());

    // Even with good PLC tags, an orchestration not classified read-only in Gateway config requires
    // durable dispatch admission and cannot bypass fencing with mode="read".
    weightQuality.set("Good");
    E1StacksRouteCore.HttpRes admissionBlocked = routeCore.handleInvoke(disguisedMutation);
    assertEquals(409, admissionBlocked.statusCode(), admissionBlocked.bodyJson());
    assertTrue(admissionBlocked.bodyJson().contains("LOCK_LOST"));
    assertEquals(2, tagReads.get());
    assertEquals(0, aisCalls.get());

    // Profiles loaded from Gateway profiles.json fail closed when readOnlyOrchestrations is omitted
    // and only allow read-only bypass for orchestrations explicitly listed in trusted config.
    String baseUrl = "http://127.0.0.1:" + mockAis.getAddress().getPort();
    Path config = tempDir.resolve("trusted-profiles.json");
    Files.writeString(
        config,
        """
        {"profiles":[
          {"profileId":"default","baseUrl":"%s","authMode":"token","allowInsecureHttp":true,"allowedOrchPrefix":"ORCH_"},
          {"profileId":"classified","baseUrl":"%s","authMode":"token","allowInsecureHttp":true,"allowedOrchPrefix":"ORCH_","readOnlyOrchestrations":["ORCH_LOOKUP"]}
        ]}
        """
            .formatted(baseUrl, baseUrl));
    E1StacksRouteCore fileBackedCore =
        new E1StacksRouteCore(new ProfileRegistry(config), proxy, checkpointStore, "8.3.11");
    assertEquals(
        409,
        fileBackedCore
            .handleInvoke(
                authedReq(
                    "POST",
                    "csrf-token-123",
                    """
                    {"kind":"orchestration","connectionProfile":"default","name":"ORCH_LOOKUP","mode":"read"}
                    """))
            .statusCode());
    assertEquals(
        200,
        fileBackedCore
            .handleInvoke(
                authedReq(
                    "POST",
                    "csrf-token-123",
                    """
                    {"kind":"orchestration","connectionProfile":"classified","name":"ORCH_LOOKUP","mode":"read"}
                    """))
            .statusCode());
    assertEquals(1, aisCalls.get());
  }

  @Test
  void readsBothRequiredTagsBeforeDispatch() {
    AtomicInteger reads = new AtomicInteger();
    E1StacksRouteCore.HttpReq mutation =
        prepareTagMutation(
            paths -> {
              reads.incrementAndGet();
              return Map.of("weight", "Good", "speed", 192);
            });
    assertEquals(200, routeCore.handleInvoke(mutation).statusCode());
    assertEquals(1, reads.get());
    assertEquals(1, aisCalls.get());
  }

  @Test
  void rejectsUnrecognizedNumbersOnTheSecondRequiredTag() {
    assertQualityBlocked(prepareTagMutation(paths -> Map.of("weight", 192, "speed", 64)));
  }

  @Test
  void gatewayUsesDeclaredPathsAndRejectsPartialOrStaleBatches() throws Exception {
    Path config = tempDir.resolve("profiles.json");
    Files.writeString(config, """
        {"profiles":[], "tags":{
          "weight":{"mode":"read","defaultPath":"[default]Weight","requireGoodQuality":true},
          "speed":{"defaultPath":"[default]Speed"},
          "ack":{"mode":"write"},
          "display":{"mode":"read","requireGoodQuality":false}
        }}
        """);
    TagAllowlistPolicy policy = E1StacksGatewayHook.loadTagPolicy(config);
    var paths = policy.requiredReadPaths();
    assertEquals(Map.of("weight", "[default]Weight", "speed", "[default]Speed"), paths);
    var expected =
        List.of(TagPathParser.parse("[default]Weight"), TagPathParser.parse("[default]Speed"));
    var good = new BasicQualifiedValue(125.5, QualityCode.Good);
    var stale = new BasicQualifiedValue(10, QualityCode.Bad_Stale);
    var batch = new AtomicReference<List<QualifiedValue>>(List.of(good, stale));
    TagManager manager =
        (TagManager)
            Proxy.newProxyInstance(
                TagManager.class.getClassLoader(),
                new Class<?>[] {TagManager.class},
                (target, method, args) -> {
                  assertEquals("readAsync", method.getName());
                  assertEquals(expected, args[0]);
                  return CompletableFuture.completedFuture(batch.get());
                });
    var denied =
        policy.verifyMutationInputQualities(E1StacksGatewayHook.readTagQualities(manager, paths));
    assertFalse(denied.allowed());
    assertTrue(denied.reason().contains("speed"));
    batch.set(List.of(good));
    assertThrows(IOException.class, () -> E1StacksGatewayHook.readTagQualities(manager, paths));
    batch.set(List.of(good, good));
    assertTrue(
        policy.verifyMutationInputQualities(E1StacksGatewayHook.readTagQualities(manager, paths))
            .allowed());
  }

  @Test
  void malformedGatewayRequirementCannotSilentlyDisableQualityChecks() throws IOException {
    Path config = tempDir.resolve("profiles.json");
    Files.writeString(config, """
        {"tags":{"weight":{"mode":"read","requireGoodQuality":"broken"}}}
        """);
    assertThrows(IllegalArgumentException.class, () -> E1StacksGatewayHook.loadTagPolicy(config));
  }

  @Test
  void checkpointEndpointPersistsAcrossReopenAndRejectsUnfencedWritesAndInvokes() {
    assertEquals("wal", checkpointStore.readJournalMode().toLowerCase());
    assertEquals(2, checkpointStore.readSynchronousMode());

    String scopeKey = "v2|mutation-checkpoint|wo-complete|M30";
    String journalJson = buildPendingJournalJson(scopeKey, "att-1", "rev-1");

    // Unfenced checkpoint PUT and DELETE MUST fail closed with 409 LOCK_LOST.
    JsonObject unfencedPut = new JsonObject();
    unfencedPut.addProperty("value", journalJson);
    unfencedPut.addProperty("nextRevision", "rev-1");
    assertEquals(
        409,
        routeCore
            .handlePutCheckpoint(
                authedReq("PUT", "csrf-token-123", GSON.toJson(unfencedPut)), "line-1", scopeKey)
            .statusCode());
    assertTrue(checkpointStore.getCheckpoint("line-1", scopeKey).isEmpty());

    // Unfenced durable orchestration invoke MUST fail closed with 409 LOCK_LOST and 0 AIS calls.
    String unfencedInvoke =
        """
        {
          "kind": "orchestration",
          "connectionProfile": "default",
          "stationKey": "line-1",
          "name": "ORCH_WO_COMPLETE",
          "payload": { "WorkOrder": "00480102" }
        }
        """;
    assertEquals(
        409,
        routeCore.handleInvoke(authedReq("POST", "csrf-token-123", unfencedInvoke)).statusCode());
    assertEquals(0, aisCalls.get());

    // Mutating Form Service marked mode="read" MUST STILL be rejected with 409 LOCK_LOST.
    String disguisedFormWrite =
        """
        {
          "kind": "service",
          "mode": "read",
          "stationKey": "line-1",
          "service": "/formservice.ais",
          "payload": { "formName": "P4113_W4113A", "formServiceAction": "U" }
        }
        """;
    assertEquals(
        409,
        routeCore
            .handleInvoke(authedReq("POST", "csrf-token-123", disguisedFormWrite))
            .statusCode());
    assertEquals(0, aisCalls.get());

    // Read-only Data Service and read-only Form Service succeed without a mutation lease fence.
    assertEquals(
        200,
        routeCore
            .handleInvoke(
                authedReq(
                    "POST",
                    "csrf-token-123",
                    "{\"kind\":\"service\",\"mode\":\"read\",\"service\":\"/dataservice.ais\",\"payload\":{}}"))
            .statusCode());
    assertEquals(
        200,
        routeCore
            .handleInvoke(
                authedReq(
                    "POST",
                    "csrf-token-123",
                    "{\"kind\":\"service\",\"mode\":\"read\",\"service\":\"/formservice.ais\",\"payload\":{\"formName\":\"P4101\",\"formServiceAction\":\"R\"}}"))
            .statusCode());
    assertEquals(2, aisCalls.get());

    // Fenced CAS claim + durable operation-bound invoke succeeds and survives reopen.
    TestLease lease = acquireSessionLease("sess-1", "lock-wo-1", scopeKey, "att-1", "");
    assertEquals(
        200,
        claimPendingCheckpoint("sess-1", lease, scopeKey, "att-1", null, "rev-1").statusCode());

    E1StacksRouteCore.HttpRes res =
        routeCore.handleInvoke(
            authedReq(
                "POST",
                "csrf-token-123",
                buildDurableInvokeBody(lease, scopeKey, "att-1", "rev-1", "ORCH_WO_COMPLETE")));
    assertEquals(200, res.statusCode());
    assertEquals(3, aisCalls.get());
    assertTrue(checkpointStore.getCheckpoint("line-1", "e1-stacks.pending.wo-complete").isEmpty());

    // Reopen SQLite from disk to prove checkpoint + dispatch durability across Gateway restarts.
    checkpointStore.close();
    checkpointStore = new CheckpointStore(tempDir.resolve("checkpoints.db"));
    Optional<CheckpointStore.CheckpointEntry> persisted =
        checkpointStore.getCheckpointEntry("line-1", scopeKey);
    assertTrue(persisted.isPresent());
    assertEquals("rev-1", persisted.get().revision());
    assertEquals(journalJson, persisted.get().valueJson());
    Optional<CheckpointStore.DispatchRecord> dispatch =
        checkpointStore.getDispatch("line-1", scopeKey, "att-1");
    assertTrue(dispatch.isPresent());
    assertEquals("completed", dispatch.get().status());
  }

  @Test
  void enforcesOperationBoundFencingAtomicDispatchAdmissionAndCasPrefixList() {
    String scopeA = "v2|mutation-checkpoint|spec-A|M30";
    String scopeB = "v2|mutation-checkpoint|spec-B|M30";
    String scopePct = "v2|mutation-checkpoint|spec_%_lit|M30";

    TestLease leaseA = acquireSessionLease("sess-1", "lock-a", scopeA, "att-a1", "");

    // Lease bound to scopeA MUST NOT write checkpoint for scopeB!
    assertEquals(
        409,
        claimPendingCheckpoint("sess-1", leaseA, scopeB, "att-a1", null, "rev-b1").statusCode());
    assertTrue(checkpointStore.getCheckpoint("line-1", scopeB).isEmpty());

    // Durable invoke BEFORE pending checkpoint is committed MUST fail with 409 ATTEMPT_CONFLICT (0 AIS calls).
    E1StacksRouteCore.HttpRes noCheckpointRes =
        routeCore.handleInvoke(
            authedReq(
                "POST",
                "csrf-token-123",
                buildDurableInvokeBody(leaseA, scopeA, "att-a1", "rev-a1", "ORCH_WO_COMPLETE")));
    assertEquals(409, noCheckpointRes.statusCode());
    assertTrue(noCheckpointRes.bodyJson().contains("ATTEMPT_CONFLICT"));
    assertEquals(0, aisCalls.get());

    // Commit pending checkpoint for scopeA at rev-a1.
    assertEquals(
        200,
        claimPendingCheckpoint("sess-1", leaseA, scopeA, "att-a1", null, "rev-a1").statusCode());

    // Duplicate create (expectedRevision empty when row exists) MUST fail with 409 REVISION_CONFLICT.
    E1StacksRouteCore.HttpRes dupCreate =
        claimPendingCheckpoint("sess-1", leaseA, scopeA, "att-a1", null, "rev-a2");
    assertEquals(409, dupCreate.statusCode());
    assertTrue(dupCreate.bodyJson().contains("REVISION_CONFLICT"));

    // Wrong expectedRevision on update MUST fail with 409 REVISION_CONFLICT.
    E1StacksRouteCore.HttpRes badCas =
        claimPendingCheckpoint("sess-1", leaseA, scopeA, "att-a1", "rev-wrong", "rev-a2");
    assertEquals(409, badCas.statusCode());
    assertTrue(badCas.bodyJson().contains("REVISION_CONFLICT"));

    // Invoking with wrong revision or wrong attemptId MUST fail with 409 and 0 AIS calls.
    assertEquals(
        409,
        routeCore
            .handleInvoke(
                authedReq(
                    "POST",
                    "csrf-token-123",
                    buildDurableInvokeBody(leaseA, scopeA, "att-a1", "rev-wrong", "ORCH_WO_COMPLETE")))
            .statusCode());
    assertEquals(
        409,
        routeCore
            .handleInvoke(
                authedReq(
                    "POST",
                    "csrf-token-123",
                    buildDurableInvokeBody(leaseA, scopeA, "att-other", "rev-a1", "ORCH_WO_COMPLETE")))
            .statusCode());
    assertEquals(0, aisCalls.get());

    // Valid operation-bound durable invoke succeeds once, then duplicate re-invoke is blocked fail-closed!
    assertEquals(
        200,
        routeCore
            .handleInvoke(
                authedReq(
                    "POST",
                    "csrf-token-123",
                    buildDurableInvokeBody(leaseA, scopeA, "att-a1", "rev-a1", "ORCH_WO_COMPLETE")))
            .statusCode());
    assertEquals(1, aisCalls.get());

    E1StacksRouteCore.HttpRes dupDispatch =
        routeCore.handleInvoke(
            authedReq(
                "POST",
                "csrf-token-123",
                buildDurableInvokeBody(leaseA, scopeA, "att-a1", "rev-a1", "ORCH_WO_COMPLETE")));
    assertEquals(409, dupDispatch.statusCode());
    assertTrue(dupDispatch.bodyJson().contains("DISPATCH_ALREADY_ADMITTED"));
    assertEquals(1, aisCalls.get());

    // Native prefix listing returns exact literal prefix matches without SQL LIKE wildcard leaks.
    TestLease leasePct = acquireSessionLease("sess-1", "lock-pct", scopePct, "att-p1", "");
    assertEquals(
        200,
        claimPendingCheckpoint("sess-1", leasePct, scopePct, "att-p1", null, "rev-p1")
            .statusCode());

    E1StacksRouteCore.HttpRes listAll =
        routeCore.handleListCheckpoints(
            authedReq("GET", "", ""), "line-1", "v2|mutation-checkpoint|");
    assertEquals(200, listAll.statusCode());
    JsonObject listAllJson = JsonParser.parseString(listAll.bodyJson()).getAsJsonObject();
    assertEquals(2, listAllJson.getAsJsonArray("entries").size());
    assertEquals(1, listAllJson.getAsJsonArray("dispatches").size());

    E1StacksRouteCore.HttpRes listLiteralPct =
        routeCore.handleListCheckpoints(
            authedReq("GET", "", ""), "line-1", "v2|mutation-checkpoint|spec_%");
    assertEquals(200, listLiteralPct.statusCode());
    JsonArray pctEntries =
        JsonParser.parseString(listLiteralPct.bodyJson())
            .getAsJsonObject()
            .getAsJsonArray("entries");
    assertEquals(1, pctEntries.size());
    assertEquals(scopePct, pctEntries.get(0).getAsJsonObject().get("key").getAsString());

    // CAS DELETE rejects stale expectedRevision and succeeds with matching revision + active fence.
    assertEquals(
        409,
        routeCore
            .handleDeleteCheckpoint(
                authedReqForSession(
                    "sess-1",
                    "DELETE",
                    "csrf-token-123",
                    "",
                    leasePct.lockName(),
                    leasePct.fenceToken(),
                    leasePct.ownerId()),
                "line-1",
                scopePct,
                "rev-wrong")
            .statusCode());
    assertTrue(checkpointStore.getCheckpoint("line-1", scopePct).isPresent());

    assertEquals(
        200,
        routeCore
            .handleDeleteCheckpoint(
                authedReqForSession(
                    "sess-1",
                    "DELETE",
                    "csrf-token-123",
                    "",
                    leasePct.lockName(),
                    leasePct.fenceToken(),
                    leasePct.ownerId()),
                "line-1",
                scopePct,
                "rev-p1")
            .statusCode());
    assertTrue(checkpointStore.getCheckpoint("line-1", scopePct).isEmpty());
  }

  @Test
  void leaseRenewalAndGatewayDispatchLeaseGuardFailClosed() {
    checkpointStore.tryAcquireStationFence("line-1", "sess-1");
    String scopeKey = "v2|bulk-ledger|bulk-wo|M30";
    E1StacksRouteCore.HttpRes acquired =
        routeCore.handleAcquireLock(
            authedReq("POST", "csrf-token-123", "{\"ownerId\":\"frame-2:1\"}"),
            "line-1",
            "bulk-wo");
    assertEquals(200, acquired.statusCode());
    JsonObject leaseA = JsonParser.parseString(acquired.bodyJson()).getAsJsonObject();
    String ownerA = leaseA.get("ownerId").getAsString();
    String fenceA = leaseA.get("fenceToken").getAsString();
    TestLease testLeaseA = new TestLease("bulk-wo", ownerA, fenceA);
    assertTrue(ownerA.startsWith("sess-1::"));
    assertTrue(fenceA.startsWith("ft-"));

    // Cross-session collision check: DIFFERENT Perspective session sending identical client ownerId MUST get 409 LOCKED!
    assertEquals(
        409,
        routeCore
            .handleAcquireLock(
                authedReqForSession(
                    "sess-2", "POST", "csrf-token-123", "{\"ownerId\":\"frame-2:1\"}", "", "", ""),
                "line-1",
                "bulk-wo")
            .statusCode());

    // Even SAME session attempting fresh acquire while unexpired MUST fail closed (no re-entry).
    assertEquals(
        409,
        routeCore
            .handleAcquireLock(
                authedReq("POST", "csrf-token-123", "{\"ownerId\":\"frame-2:1\"}"),
                "line-1",
                "bulk-wo")
            .statusCode());

    // Active owner with matching fenceToken can renew; wrong fenceToken or foreign session gets 409 LOCK_LOST.
    assertEquals(
        200,
        routeCore
            .handleRenewLock(
                authedReq(
                    "POST",
                    "csrf-token-123",
                    "{\"ownerId\":\"" + ownerA + "\",\"fenceToken\":\"" + fenceA + "\"}"),
                "line-1",
                "bulk-wo")
            .statusCode());
    assertEquals(
        409,
        routeCore
            .handleRenewLock(
                authedReq(
                    "POST",
                    "csrf-token-123",
                    "{\"ownerId\":\"" + ownerA + "\",\"fenceToken\":\"ft-stale\"}"),
                "line-1",
                "bulk-wo")
            .statusCode());
    assertEquals(
        409,
        routeCore
            .handleRenewLock(
                authedReqForSession(
                    "sess-2",
                    "POST",
                    "csrf-token-123",
                    "{\"ownerId\":\"" + ownerA + "\",\"fenceToken\":\"" + fenceA + "\"}",
                    "",
                    "",
                    ""),
                "line-1",
                "bulk-wo")
            .statusCode());

    // Fenced checkpoint PUT rejects stale fenceToken without mutating SQLite, and accepts active fenceToken.
    assertEquals(
        409,
        claimPendingCheckpoint(
                "sess-1", new TestLease("bulk-wo", ownerA, "ft-stale"), scopeKey, "att-1", null, "rev-1")
            .statusCode());
    assertTrue(checkpointStore.getCheckpoint("line-1", scopeKey).isEmpty());

    assertEquals(
        200,
        claimPendingCheckpoint("sess-1", testLeaseA, scopeKey, "att-1", null, "rev-1")
            .statusCode());

    // Stale fenceToken or foreign session on durable invoke is rejected before AIS.
    assertEquals(
        409,
        routeCore
            .handleInvoke(
                authedReq(
                    "POST",
                    "csrf-token-123",
                    buildDurableInvokeBody(
                        new TestLease("bulk-wo", ownerA, "ft-stale"),
                        scopeKey,
                        "att-1",
                        "rev-1",
                        "ORCH_WO_COMPLETE")))
            .statusCode());
    assertEquals(
        409,
        routeCore
            .handleInvoke(
                authedReqForSession(
                    "sess-2",
                    "POST",
                    "csrf-token-123",
                    buildDurableInvokeBody(testLeaseA, scopeKey, "att-1", "rev-1", "ORCH_WO_COMPLETE"),
                    "",
                    "",
                    ""))
            .statusCode());
    assertEquals(0, aisCalls.get());

    // Active lease owner proceeds normally on AIS invoke.
    assertEquals(
        200,
        routeCore
            .handleInvoke(
                authedReq(
                    "POST",
                    "csrf-token-123",
                    buildDurableInvokeBody(testLeaseA, scopeKey, "att-1", "rev-1", "ORCH_WO_COMPLETE")))
            .statusCode());
    assertEquals(1, aisCalls.get());

    // After release, old fenceToken is rejected on both AIS invoke and checkpoint delete.
    assertEquals(
        200,
        routeCore
            .handleReleaseLock(
                authedReq("DELETE", "csrf-token-123", ""), "line-1", "bulk-wo", ownerA, fenceA)
            .statusCode());
    assertEquals(
        409,
        routeCore
            .handleInvoke(
                authedReq(
                    "POST",
                    "csrf-token-123",
                    buildDurableInvokeBody(testLeaseA, scopeKey, "att-1", "rev-1", "ORCH_WO_COMPLETE")))
            .statusCode());
    assertEquals(
        409,
        routeCore
            .handleDeleteCheckpoint(
                authedReqForSession(
                    "sess-1", "DELETE", "csrf-token-123", "", "bulk-wo", fenceA, ownerA),
                "line-1",
                scopeKey,
                "rev-1")
            .statusCode());
    assertEquals(1, aisCalls.get());
  }

  @Test
  void http5xxAndOversizedRepliesSettleToUnknownAndPreserveVisibleAdmittedDispatch() {
    String scope500 = "v2|mutation-checkpoint|wo-500|M30";
    TestLease lease1 = acquireSessionLease("sess-1", "lock-500", scope500, "att-500", "");
    assertEquals(
        200,
        claimPendingCheckpoint("sess-1", lease1, scope500, "att-500", null, "rev-500").statusCode());

    nextStatus = 500;
    nextBody = "{\"message\":\"JDE internal error\"}";
    E1StacksRouteCore.HttpRes res =
        routeCore.handleInvoke(
            authedReq(
                "POST",
                "csrf-token-123",
                buildDurableInvokeBody(lease1, scope500, "att-500", "rev-500", "ORCH_WO_COMPLETE")));
    assertEquals(502, res.statusCode());
    assertEquals(1, aisCalls.get(), "Uncertain 5xx write must never auto-retry.");
    assertTrue(res.bodyJson().contains("\"outcome\":\"unknown\""));

    // Release lease (simulating lease expiry / client disconnect): checkpoint AND admitted uncertain dispatch stay visible!
    routeCore.handleReleaseLock(
        authedReq("DELETE", "csrf-token-123", ""),
        "line-1",
        lease1.lockName(),
        lease1.ownerId(),
        lease1.fenceToken());
    E1StacksRouteCore.HttpRes getCp =
        routeCore.handleGetCheckpoint(authedReq("GET", "", ""), "line-1", scope500);
    assertEquals(200, getCp.statusCode());
    JsonObject cpJson = JsonParser.parseString(getCp.bodyJson()).getAsJsonObject();
    assertEquals("rev-500", cpJson.get("revision").getAsString());
    assertTrue(cpJson.has("dispatch"));
    assertEquals("uncertain", cpJson.getAsJsonObject("dispatch").get("status").getAsString());

    // Oversized body (> 4096 bytes) also maps cleanly to OutcomeUnknown.
    String scopeOver = "v2|mutation-checkpoint|wo-over|M30";
    TestLease lease2 = acquireSessionLease("sess-1", "lock-over", scopeOver, "att-over", "");
    assertEquals(
        200,
        claimPendingCheckpoint("sess-1", lease2, scopeOver, "att-over", null, "rev-over")
            .statusCode());
    nextStatus = 200;
    nextBody = "\"" + "X".repeat(6_000) + "\"";
    E1StacksRouteCore.HttpRes oversize =
        routeCore.handleInvoke(
            authedReq(
                "POST",
                "csrf-token-123",
                buildDurableInvokeBody(lease2, scopeOver, "att-over", "rev-over", "ORCH_WO_COMPLETE")));
    assertEquals(502, oversize.statusCode());
    assertTrue(oversize.bodyJson().contains("OUTCOME_UNKNOWN"));
  }

  @Test
  void jdeWarningPassesThroughForClientOutcomeClassification() {
    nextStatus = 200;
    nextBody = "{\"jde__status\":\"WARNING\",\"jde__simpleMessage\":\"Continue on error triggered\"}";
    String scope = "v2|mutation-checkpoint|wo-warn|M30";
    TestLease lease = acquireSessionLease("sess-1", "lock-warn", scope, "att-w1", "");
    assertEquals(
        200, claimPendingCheckpoint("sess-1", lease, scope, "att-w1", null, "rev-w1").statusCode());
    E1StacksRouteCore.HttpRes res =
        routeCore.handleInvoke(
            authedReq(
                "POST",
                "csrf-token-123",
                buildDurableInvokeBody(lease, scope, "att-w1", "rev-w1", "ORCH_WO_COMPLETE")));
    assertEquals(200, res.statusCode());
    assertTrue(res.bodyJson().contains("\"jde__status\":\"WARNING\""));
  }

  @Test
  void http444InvalidatesTokenAndReauthKeepsTokenInGatewayRamOnly() {
    E1StacksRouteCore.HttpRes reauthRes =
        routeCore.handleReauth(
            authedReq(
                "POST",
                "csrf-token-123",
                "{\"username\":\"JDE_OP\",\"password\":\"secret\",\"environment\":\"JDV920\"}"));
    assertEquals(200, reauthRes.statusCode());
    assertFalse(
        reauthRes.bodyJson().contains("SECRET_AIS_TOKEN_999"),
        "AIS token must never leak to browser response.");
    assertTrue(sessionVault.get("sess-1", "default").isPresent());

    nextStatus = 444;
    nextBody = "{\"message\":\"Session expired\"}";
    E1StacksRouteCore.HttpRes expired =
        routeCore.handleInvoke(
            authedReq(
                "POST",
                "csrf-token-123",
                "{\"kind\":\"orchestration\",\"mode\":\"read\",\"name\":\"ORCH_WO_QUERY\",\"payload\":{}}"));
    assertEquals(444, expired.statusCode());
    assertTrue(expired.bodyJson().contains("SESSION_EXPIRED"));
    assertTrue(sessionVault.get("sess-1", "default").isEmpty());
  }

  @Test
  void rejectsMissingCsrfAndUnauthenticatedCalls() {
    E1StacksRouteCore.HttpRes badCsrf =
        routeCore.handleInvoke(
            authedReq(
                "POST",
                "wrong-csrf",
                "{\"kind\":\"orchestration\",\"mode\":\"read\",\"name\":\"ORCH_WO_COMPLETE\",\"payload\":{}}"));
    assertEquals(403, badCsrf.statusCode());

    E1StacksRouteCore.HttpReq unauthed =
        new E1StacksRouteCore.HttpReq("GET", "default", "line-1", "", "", false, null, "");
    assertEquals(401, routeCore.handleHealth(unauthed, "default").statusCode());
  }

  @Test
  void enforcesPerStationLockContentionAndHealthChecks() {
    E1StacksRouteCore.HttpRes first =
        routeCore.handleAcquireLock(
            authedReq("POST", "csrf-token-123", "{\"ownerId\":\"tab-A\"}"),
            "line-1",
            "bulk-wo");
    assertEquals(200, first.statusCode());

    E1StacksRouteCore.HttpRes second =
        routeCore.handleAcquireLock(
            authedReq("POST", "csrf-token-123", "{\"ownerId\":\"tab-B\"}"),
            "line-1",
            "bulk-wo");
    assertEquals(409, second.statusCode());

    // A foreign/stale owner release must NOT steal or delete tab-A's active lock.
    assertEquals(
        200,
        routeCore
            .handleReleaseLock(authedReq("DELETE", "csrf-token-123", ""), "line-1", "bulk-wo", "tab-B")
            .statusCode());
    assertEquals(
        409,
        routeCore
            .handleAcquireLock(
                authedReq("POST", "csrf-token-123", "{\"ownerId\":\"tab-B\"}"),
                "line-1",
                "bulk-wo")
            .statusCode());

    assertEquals(
        200,
        routeCore
            .handleReleaseLock(authedReq("DELETE", "csrf-token-123", ""), "line-1", "bulk-wo", "tab-A")
            .statusCode());
    assertEquals(
        200,
        routeCore
            .handleAcquireLock(
                authedReq("POST", "csrf-token-123", "{\"ownerId\":\"tab-B\"}"),
                "line-1",
                "bulk-wo")
            .statusCode());

    E1StacksRouteCore.HttpRes health =
        routeCore.handleHealth(authedReq("GET", "", ""), "default");
    assertEquals(200, health.statusCode());
    JsonObject h = JsonParser.parseString(health.bodyJson()).getAsJsonObject();
    assertTrue(h.get("ok").getAsBoolean());
    assertTrue(h.get("sqliteReady").getAsBoolean());
    assertTrue(h.get("aisReachable").getAsBoolean());
    assertEquals("token", h.get("authMode").getAsString());
  }

  @Test
  void mapsPhase18AisUrlsServesModeACatalogAndStoresServerSideOidcBearer() {
    assertEquals(
        "https://ais.example.com/jderest/discover",
        AisProxyClient.resolveServiceUrl("https://ais.example.com", "/discover.ais", "v2"));
    assertEquals(
        "https://ais.example.com/jderest/v2/defaultconfig",
        AisProxyClient.resolveServiceUrl("https://ais.example.com", "/capabilities.ais", "v2"));
    assertEquals(
        "https://ais.example.com/jderest/v2/notification/discover",
        AisProxyClient.resolveServiceUrl("https://ais.example.com", "/notifications.ais", "v2"));
    assertEquals(
        "https://ais.example.com/jderest/v2/report/status",
        AisProxyClient.resolveServiceUrl("https://ais.example.com", "/report/status.ais", "v2"));
    assertEquals(
        "https://ais.example.com/jderest/v2/dataservice",
        AisProxyClient.resolveServiceUrl("https://ais.example.com", "/dataservice.ais", "v2"));

    sessionVault.putOidcBearer("sess-oidc", "eyJ.oidc.token");
    sessionVault.putOidcBearer("user:OP_USER", "eyJ.user.token");
    assertEquals(Optional.of("eyJ.oidc.token"), sessionVault.getOidcBearer("sess-oidc", "OP_USER"));
    assertEquals(Optional.of("eyJ.user.token"), sessionVault.getOidcBearer("other-sess", "OP_USER"));
    sessionVault.invalidateOidcBearer("sess-oidc");
    assertEquals(Optional.of("eyJ.user.token"), sessionVault.getOidcBearer("sess-oidc", "OP_USER"));

    nextBody = "{\"ServiceRequest1\":{\"fs_DATABROWSE_F55STACKS\":{\"data\":{\"gridData\":{\"rowset\":[]}}}}}";
    E1StacksRouteCore.HttpRes catRes =
        routeCore.handleCatalog(authedReq("GET", "", ""), "default", "WH_OP");
    assertEquals(200, catRes.statusCode());
    assertTrue(catRes.bodyJson().contains("fs_DATABROWSE_F55STACKS"));
  }

  @Test
  void expiredLeaseCanBeTakenOverAtomicallyAndInvalidatesLapsedFencingToken() {
    AtomicLong nowMs = new AtomicLong(1_700_000_000_000L);
    Clock mutableClock =
        new Clock() {
          @Override
          public ZoneOffset getZone() {
            return ZoneOffset.UTC;
          }

          @Override
          public Clock withZone(java.time.ZoneId zone) {
            return this;
          }

          @Override
          public Instant instant() {
            return Instant.ofEpochMilli(nowMs.get());
          }
        };

    try (CheckpointStore timedStore =
        new CheckpointStore(tempDir.resolve("timed-checkpoints.db"), mutableClock)) {
      Optional<CheckpointStore.LockLease> leaseA =
          timedStore.acquireLockLease("line-1", "op-lock", "sess-1::nonce-a", 5_000L);
      assertTrue(leaseA.isPresent());

      // Before expiry, even the same owner or another owner cannot take over via acquireLockLease.
      assertTrue(
          timedStore.acquireLockLease("line-1", "op-lock", "sess-1::nonce-a", 5_000L).isEmpty());
      assertTrue(
          timedStore.acquireLockLease("line-1", "op-lock", "sess-2::nonce-b", 5_000L).isEmpty());

      // Advance past TTL: lease A lapses and session B atomically acquires a new fencing token.
      nowMs.addAndGet(6_000L);
      assertEquals(
          CheckpointStore.MutationOutcome.LOCK_LOST,
          timedStore.putCheckpointCasFenced(
              "line-1",
              "cp-1",
              "{\"stale\":true}",
              null,
              "rev-stale",
              "op-lock",
              leaseA.get().ownerId(),
              leaseA.get().fenceToken(),
              "att-stale"));
      assertTrue(timedStore.getCheckpoint("line-1", "cp-1").isEmpty());

      Optional<CheckpointStore.LockLease> leaseB =
          timedStore.acquireLockLease("line-1", "op-lock", "sess-2::nonce-b", 5_000L);
      assertTrue(leaseB.isPresent());
      assertFalse(leaseA.get().fenceToken().equals(leaseB.get().fenceToken()));

      // Lapsed lease A cannot renew, write checkpoints, or release lease B.
      assertFalse(
          timedStore.renewLock(
              "line-1", "op-lock", leaseA.get().ownerId(), leaseA.get().fenceToken(), 5_000L));
      assertEquals(
          CheckpointStore.MutationOutcome.LOCK_LOST,
          timedStore.putCheckpointCasFenced(
              "line-1",
              "cp-1",
              "{\"stale\":true}",
              null,
              "rev-stale",
              "op-lock",
              leaseA.get().ownerId(),
              leaseA.get().fenceToken(),
              "att-stale"));
      timedStore.releaseLock("line-1", "op-lock", leaseA.get().ownerId(), leaseA.get().fenceToken());
      assertTrue(
          timedStore.isLockHeldByFence(
              "line-1", "op-lock", leaseB.get().ownerId(), leaseB.get().fenceToken()));

      // Active lease B writes checkpoint with CAS cleanly.
      assertEquals(
          CheckpointStore.MutationOutcome.OK,
          timedStore.putCheckpointCasFenced(
              "line-1",
              "cp-1",
              "{\"owner\":\"B\"}",
              null,
              "rev-b1",
              "op-lock",
              leaseB.get().ownerId(),
              leaseB.get().fenceToken(),
              "att-b1"));
      assertEquals(Optional.of("{\"owner\":\"B\"}"), timedStore.getCheckpoint("line-1", "cp-1"));
    }
  }

  @Test
  void rejectsMalformedServiceVersionBeforeClassificationAndFailsClosedOnMutatingFormServicePayloads() {
    AtomicInteger tagReads = new AtomicInteger();
    prepareTagMutation(
        paths -> {
          tagReads.incrementAndGet();
          return Map.of("weight", "Bad_Stale", "speed", "Good");
        });

    // Malformed API version attempting to smuggle an orchestrator/mutation path via read-only
    // service classification MUST fail closed with 400 BAD_REQUEST before classification, tag
    // reads, or any AIS dispatch.
    for (String badVersion :
        List.of(
            "orchestrator/ORCH_WO_COMPLETE#",
            "orchestrator/ORCH_WO_COMPLETE?",
            "v2/formservice",
            "../orchestrator/ORCH_WO_COMPLETE",
            "v0",
            "v2#frag")) {
      JsonObject body = new JsonObject();
      body.addProperty("kind", "service");
      body.addProperty("mode", "read");
      body.addProperty("service", "/dataservice.ais");
      body.addProperty("version", badVersion);
      body.add("payload", new JsonObject());
      E1StacksRouteCore.HttpRes res =
          routeCore.handleInvoke(authedReq("POST", "csrf-token-123", GSON.toJson(body)));
      assertEquals(400, res.statusCode(), "Expected 400 for version=" + badVersion + ": " + res.bodyJson());
      assertTrue(res.bodyJson().contains("BAD_REQUEST"));
    }
    assertEquals(0, tagReads.get());
    assertEquals(0, aisCalls.get());

    // Direct resolver must also reject invalid API version and query/fragment smuggling in servicePath.
    assertThrows(
        IllegalArgumentException.class,
        () ->
            AisProxyClient.resolveServiceRoute(
                "https://ais.example.com", "/dataservice.ais", "orchestrator/ORCH_SHIP#"));
    assertThrows(
        IllegalArgumentException.class,
        () ->
            AisProxyClient.resolveServiceRoute(
                "https://ais.example.com", "/dataservice.ais?foo=1", "v2"));

    // /formservice with formServiceAction="R" and non-empty formActions (e.g. DoAction pressing
    // OK/Save) MUST NOT be treated as read-only: it fails closed into PLC tag quality + write admission.
    long fenceGen = checkpointStore.getStationFence("line-1").orElseThrow().generation();
    String disguisedFormAction =
        """
        {
          "kind": "service",
          "mode": "read",
          "stationKey": "line-1",
          "stationFenceGeneration": %d,
          "service": "/formservice.ais",
          "version": "v2",
          "payload": {
            "formName": "P4113_W4113A",
            "formServiceAction": "R",
            "formActions": [
              { "command": "DoAction", "controlID": "12" }
            ]
          }
        }
        """
            .formatted(fenceGen);
    E1StacksRouteCore.HttpRes formActionRes =
        routeCore.handleInvoke(authedReq("POST", "csrf-token-123", disguisedFormAction));
    assertEquals(409, formActionRes.statusCode(), formActionRes.bodyJson());
    assertTrue(formActionRes.bodyJson().contains("TAG_QUALITY_BLOCKED"));
    assertEquals(1, tagReads.get());
    assertEquals(0, aisCalls.get());

    // /formservice with formServiceAction="R" and unexpected/mutating payload keys (e.g. actionRequest)
    // MUST also fail closed into PLC tag quality + write admission.
    String disguisedFormKey =
        """
        {
          "kind": "service",
          "mode": "read",
          "stationKey": "line-1",
          "stationFenceGeneration": %d,
          "service": "/formservice.ais",
          "payload": {
            "formName": "P4113_W4113A",
            "formServiceAction": "R",
            "actionRequest": { "formActions": [{ "command": "DoAction", "controlID": "12" }] }
          }
        }
        """
            .formatted(fenceGen);
    E1StacksRouteCore.HttpRes formKeyRes =
        routeCore.handleInvoke(authedReq("POST", "csrf-token-123", disguisedFormKey));
    assertEquals(409, formKeyRes.statusCode(), formKeyRes.bodyJson());
    assertTrue(formKeyRes.bodyJson().contains("TAG_QUALITY_BLOCKED"));
    assertEquals(2, tagReads.get());
    assertEquals(0, aisCalls.get());

    // Positive control: pure read-only /formservice with formServiceAction="R" and empty formActions
    // bypasses PLC tag quality + write admission and reaches AIS cleanly.
    String pureReadForm =
        """
        {
          "kind": "service",
          "mode": "read",
          "stationKey": "line-1",
          "service": "/formservice.ais",
          "version": "v2",
          "payload": {
            "formName": "P4101_W4101E",
            "formServiceAction": "R",
            "formActions": [],
            "returnControlIDs": "1[19,20]"
          }
        }
        """;
    E1StacksRouteCore.HttpRes pureReadRes =
        routeCore.handleInvoke(authedReq("POST", "csrf-token-123", pureReadForm));
    assertEquals(200, pureReadRes.statusCode(), pureReadRes.bodyJson());
    assertEquals(2, tagReads.get());
    assertEquals(1, aisCalls.get());

    // A14-1: Read-only /formservice with strict value-setting formActions (SetControlValue / SetQBEValue)
    // succeeds without PLC tag quality checks or mutation admission.
    String valueSettingReadForm =
        """
        {
          "kind": "service",
          "mode": "read",
          "stationKey": "line-1",
          "service": "/formservice.ais",
          "version": "v2",
          "payload": {
            "formName": "P4101_W4101E",
            "formServiceAction": "R",
            "formActions": [
              { "command": "SetControlValue", "controlID": "19", "value": "M30" },
              { "command": "SetQBEValue", "controlID": "1[20]", "value": "210" }
            ],
            "returnControlIDs": "1[19,20]"
          }
        }
        """;
    E1StacksRouteCore.HttpRes valueReadRes =
        routeCore.handleInvoke(authedReq("POST", "csrf-token-123", valueSettingReadForm));
    assertEquals(200, valueReadRes.statusCode(), valueReadRes.bodyJson());
    assertEquals(2, tagReads.get());
    assertEquals(2, aisCalls.get());

    // A14-1 negative cases: SelectRow, unknown commands, missing/non-string command, non-object
    // entries, or nested unknown fields MUST still fail closed into tag quality + write admission.
    for (String unsafeFormActions :
        List.of(
            "[{ \"command\": \"SelectRow\", \"controlID\": \"1\" }]",
            "[{ \"command\": \"SetControlValue\", \"controlID\": \"19\", \"value\": \"M30\" }, { \"command\": \"DoAction\", \"controlID\": \"12\" }]",
            "[{ \"command\": \"UnknownCommand\", \"controlID\": \"12\" }]",
            "[{ \"controlID\": \"12\" }]",
            "[{ \"command\": 123, \"controlID\": \"12\" }]",
            "[\"SetControlValue\"]",
            "[{ \"command\": \"SetControlValue\", \"controlID\": \"19\", \"gridAction\": { \"command\": \"DoAction\" } }]")) {
      String payloadJson =
          """
          {
            "kind": "service",
            "mode": "read",
            "stationKey": "line-1",
            "stationFenceGeneration": %d,
            "service": "/formservice.ais",
            "version": "v2",
            "payload": {
              "formName": "P4101_W4101E",
              "formServiceAction": "R",
              "formActions": %s
            }
          }
          """
              .formatted(fenceGen, unsafeFormActions);
      E1StacksRouteCore.HttpRes blocked =
          routeCore.handleInvoke(authedReq("POST", "csrf-token-123", payloadJson));
      assertEquals(409, blocked.statusCode(), "Expected 409 for " + unsafeFormActions + ": " + blocked.bodyJson());
      assertTrue(blocked.bodyJson().contains("TAG_QUALITY_BLOCKED"));
    }
    assertEquals(2, aisCalls.get());
  }

  @Test
  void rejectsDisallowedServicePathsAttemptingOrchestratorOrTokenBypass() {
    AtomicInteger tagReads = new AtomicInteger();
    prepareTagMutation(
        paths -> {
          tagReads.incrementAndGet();
          return Map.of("weight", "Good", "speed", "Good");
        });

    for (String[] pair :
        List.of(
            new String[] {"/orchestrator/ORCH_X", "v3"},
            new String[] {"/orchestrator/ORCH_X", "v2"},
            new String[] {"/tokenrequest/logout", "v2"},
            new String[] {"/tokenrequest", "v2"})) {
      JsonObject body = new JsonObject();
      body.addProperty("kind", "service");
      body.addProperty("mode", "read");
      body.addProperty("service", pair[0]);
      body.addProperty("version", pair[1]);
      body.add("payload", new JsonObject());
      E1StacksRouteCore.HttpRes res =
          routeCore.handleInvoke(authedReq("POST", "csrf-token-123", GSON.toJson(body)));
      assertEquals(400, res.statusCode(), "Expected 400 for " + pair[0] + ": " + res.bodyJson());
      assertTrue(res.bodyJson().contains("BAD_REQUEST"));

      assertThrows(
          IllegalArgumentException.class,
          () -> AisProxyClient.resolveServiceRoute("https://ais.example.com", pair[0], pair[1]));
    }
    assertEquals(0, tagReads.get());
    assertEquals(0, aisCalls.get());
  }

  @Test
  void failClosedWhenProfilesJsonOmitsTagsPolicyAndSupportsPlcAckOutboxAndInvokeFiles()
      throws Exception {
    Path missingFile = tempDir.resolve("missing-profiles.json");
    TagAllowlistPolicy missingPolicy = E1StacksGatewayHook.loadTagPolicy(missingFile);
    assertFalse(missingPolicy.isConfigured());
    assertFalse(missingPolicy.verifyMutationInputQualities(Map.of()).allowed());

    Path noTagsFile = tempDir.resolve("no-tags-profiles.json");
    Files.writeString(noTagsFile, "{\"profiles\":[]}");
    TagAllowlistPolicy noTagsPolicy = E1StacksGatewayHook.loadTagPolicy(noTagsFile);
    assertFalse(noTagsPolicy.isConfigured());
    assertFalse(noTagsPolicy.verifyMutationInputQualities(Map.of()).allowed());

    Path explicitEmptyTags = tempDir.resolve("empty-tags-profiles.json");
    Files.writeString(explicitEmptyTags, "{\"profiles\":[],\"tags\":{}}");
    TagAllowlistPolicy emptyPolicy = E1StacksGatewayHook.loadTagPolicy(explicitEmptyTags);
    assertTrue(emptyPolicy.isConfigured());
    assertTrue(emptyPolicy.verifyMutationInputQualities(Map.of()).allowed());

    // Durable PENDING_PLC_ACK outbox & station-global lock check.
    var ack =
        checkpointStore.recordPendingPlcAck(
            "line-1", "scope-wo", "att-wo-1", "completeAck", "[default]Line1/Ack", "SEQ-42");
    assertEquals("PENDING_PLC_ACK", ack.status());
    assertEquals(1, checkpointStore.listPendingPlcAcks("line-1").size());
    assertTrue(
        checkpointStore.settlePlcAck("line-1", "scope-wo", "att-wo-1", "completeAck", "ACK_CONFIRMED"));
    assertTrue(checkpointStore.listPendingPlcAcks("line-1").isEmpty());

    TestLease lease = acquireSessionLease("sess-1", "station-lock", "scope-f", "att-f", "");
    assertTrue(checkpointStore.isStationLockedByOther("line-1", "sess-2::"));
    assertFalse(checkpointStore.isStationLockedByOther("line-1", "sess-1::"));

    // Multipart /ais/invoke-files route enforces durable lease & forwards multipart payload.
    assertEquals(
        200, claimPendingCheckpoint("sess-1", lease, "scope-f", "att-f", null, "rev-f").statusCode());
    JsonObject meta = new JsonObject();
    meta.addProperty("connectionProfile", "default");
    meta.addProperty("stationKey", "line-1");
    meta.addProperty("name", "ORCH_UPLOAD_CERT");
    meta.addProperty("mode", "mutation");
    meta.addProperty("lockName", lease.lockName());
    meta.addProperty("lockOwnerId", lease.ownerId());
    meta.addProperty("lockFenceToken", lease.fenceToken());
    checkpointStore
        .getStationFence("line-1")
        .ifPresent(f -> meta.addProperty("stationFenceGeneration", f.generation()));
    meta.addProperty("scopeKey", "scope-f");
    meta.addProperty("attemptId", "att-f");
    meta.addProperty("revision", "rev-f");
    String boundary = "----E1TestBoundary";
    String multipart =
        "--"
            + boundary
            + "\r\nContent-Disposition: form-data; name=\"request\"\r\n\r\n"
            + GSON.toJson(meta)
            + "\r\n--"
            + boundary
            + "--\r\n";
    String extracted =
        E1StacksGatewayHook.extractMultipartRequestJson(multipart.getBytes(StandardCharsets.UTF_8));
    assertTrue(extracted.contains("ORCH_UPLOAD_CERT"));

    E1StacksRouteCore.HttpRes fileRes =
        routeCore.handleInvokeFiles(
            authedReqForSession(
                "sess-1",
                "POST",
                "csrf-token-123",
                "",
                lease.lockName(),
                lease.fenceToken(),
                lease.ownerId()),
            extracted,
            "multipart/form-data; boundary=" + boundary,
            multipart.getBytes(StandardCharsets.UTF_8));
    assertEquals(200, fileRes.statusCode(), fileRes.bodyJson());
    assertEquals(1, aisCalls.get());
  }

  @Test
  void gatewayStationFenceRevokesStaleSessionsAndEnforcesIncrementingPlcHeartbeat() {
    AtomicLong heartbeatCounter = new AtomicLong(1L);
    TagAllowlistPolicy hbPolicy =
        new TagAllowlistPolicy(
            Map.of(
                "plcHeartbeat",
                new DeclaredTag(
                    "plcHeartbeat",
                    "[default]Line1/Heartbeat",
                    TagMode.READ,
                    true,
                    10_000L,
                    true)));
    E1StacksRouteCore fencedCore =
        new E1StacksRouteCore(
            registry,
            proxy,
            checkpointStore,
            "8.3",
            null,
            hbPolicy,
            paths ->
                Map.of(
                    "plcHeartbeat",
                    new TagAllowlistPolicy.TagReading(
                        192, System.currentTimeMillis(), heartbeatCounter.get())));

    // 0. Missing station fence on a fresh station fails closed with 409 STALE_FENCE_TOKEN.
    JsonObject unfencedHbInvoke = new JsonObject();
    unfencedHbInvoke.addProperty("connectionProfile", "default");
    unfencedHbInvoke.addProperty("stationKey", "line-hb");
    unfencedHbInvoke.addProperty("name", "ORCH_COMPLETE_WO");
    unfencedHbInvoke.addProperty("mode", "mutation");
    E1StacksRouteCore.HttpRes missingFenceRes =
        fencedCore.handleInvoke(
            authedReqForSession(
                "sess-A", "POST", "csrf-token-123", GSON.toJson(unfencedHbInvoke), "", "", ""));
    assertEquals(409, missingFenceRes.statusCode(), missingFenceRes.bodyJson());
    assertTrue(missingFenceRes.bodyJson().contains("STALE_FENCE_TOKEN"));

    // 1. Session A acquires station fence (gen 1); Session B cannot silently take over without
    // supervisor force-unlock (409 STATION_FENCE_HELD).
    E1StacksRouteCore.HttpRes acqA =
        fencedCore.handleAcquireStationFence(
            authedReqForSession("sess-A", "POST", "csrf-token-123", "", "", "", ""), "line-hb");
    assertEquals(200, acqA.statusCode(), acqA.bodyJson());
    long genA = JsonParser.parseString(acqA.bodyJson()).getAsJsonObject().get("generation").getAsLong();
    assertEquals(1L, genA);

    E1StacksRouteCore.HttpRes blockedTakeover =
        fencedCore.handleAcquireStationFence(
            authedReqForSession("sess-B", "POST", "csrf-token-123", "", "", "", ""), "line-hb");
    assertEquals(409, blockedTakeover.statusCode(), blockedTakeover.bodyJson());
    assertTrue(blockedTakeover.bodyJson().contains("STATION_FENCE_HELD"));

    // Substring-spoofed roles (NOT_ADMIN, NON_SUPERVISOR) cannot force-unlock (403 FORBIDDEN).
    E1StacksRouteCore.HttpRes spoofedRoleUnlock =
        fencedCore.handleForceUnlockStation(
            new E1StacksRouteCore.HttpReq(
                "POST",
                "default",
                "line-hb",
                "csrf-token-123",
                "csrf-token-123",
                true,
                new AisProxyClient.CallerAuth(
                    "sess-spoof", "OP_USER", "", "JDV920", "NON_SUPERVISOR"),
                "{\"reason\":\"spoof\"}"),
            "line-hb");
    assertEquals(403, spoofedRoleUnlock.statusCode(), spoofedRoleUnlock.bodyJson());

    // Supervisor force-unlocks (advances to gen 2, clears holder), then Session B acquires (gen 3).
    E1StacksRouteCore.HttpRes handoverUnlock =
        fencedCore.handleForceUnlockStation(
            new E1StacksRouteCore.HttpReq(
                "POST",
                "default",
                "line-hb",
                "csrf-token-123",
                "csrf-token-123",
                true,
                new AisProxyClient.CallerAuth(
                    "sess-sup", "PLANT_SUP1", "", "JDV920", "PLANT_SUPERVISOR"),
                "{\"reason\":\"Shift handover\"}"),
            "line-hb");
    assertEquals(200, handoverUnlock.statusCode(), handoverUnlock.bodyJson());

    E1StacksRouteCore.HttpRes acqB =
        fencedCore.handleAcquireStationFence(
            authedReqForSession("sess-B", "POST", "csrf-token-123", "", "", "", ""), "line-hb");
    assertEquals(200, acqB.statusCode(), acqB.bodyJson());
    long genB = JsonParser.parseString(acqB.bodyJson()).getAsJsonObject().get("generation").getAsLong();
    assertEquals(3L, genB);

    // Stale Session A with gen 1 is rejected fail-closed with 409 STALE_FENCE_TOKEN.
    JsonObject staleInvoke = new JsonObject();
    staleInvoke.addProperty("connectionProfile", "default");
    staleInvoke.addProperty("stationKey", "line-hb");
    staleInvoke.addProperty("name", "ORCH_COMPLETE_WO");
    staleInvoke.addProperty("mode", "mutation");
    staleInvoke.addProperty("stationFenceGeneration", genA);
    E1StacksRouteCore.HttpRes staleRes =
        fencedCore.handleInvoke(
            authedReqForSession(
                "sess-A", "POST", "csrf-token-123", GSON.toJson(staleInvoke), "", "", ""));
    assertEquals(409, staleRes.statusCode(), staleRes.bodyJson());
    assertTrue(staleRes.bodyJson().contains("STALE_FENCE_TOKEN"));
    assertEquals(0, aisCalls.get());

    // 2. First positive heartbeat sample (1) establishes baseline and fails closed (409 STATIC_HEARTBEAT)
    // until an actual increment (1 -> 2) is observed!
    var hbLease1 =
        checkpointStore
            .acquireLockLease("line-hb", "hb-lock", "sess-B::c1", 60_000L, "scope-hb-1", "att-hb-1", "rev-1")
            .orElseThrow();
    assertEquals(
        CheckpointStore.MutationOutcome.OK,
        checkpointStore.putCheckpointCasFenced(
            "line-hb",
            "scope-hb-1",
            "{\"status\":\"pending\",\"attemptId\":\"att-hb-1\",\"revision\":\"rev-1\"}",
            null,
            "rev-1",
            "hb-lock",
            hbLease1.ownerId(),
            hbLease1.fenceToken(),
            "att-hb-1"));
    JsonObject okInvoke = new JsonObject();
    okInvoke.addProperty("connectionProfile", "default");
    okInvoke.addProperty("stationKey", "line-hb");
    okInvoke.addProperty("name", "ORCH_COMPLETE_WO");
    okInvoke.addProperty("mode", "mutation");
    okInvoke.addProperty("stationFenceGeneration", genB);
    okInvoke.addProperty("lockName", "hb-lock");
    okInvoke.addProperty("lockOwnerId", hbLease1.ownerId());
    okInvoke.addProperty("lockFenceToken", hbLease1.fenceToken());
    okInvoke.addProperty("scopeKey", "scope-hb-1");
    okInvoke.addProperty("attemptId", "att-hb-1");
    okInvoke.addProperty("revision", "rev-1");
    E1StacksRouteCore.HttpRes baselineRes =
        fencedCore.handleInvoke(
            authedReqForSession(
                "sess-B", "POST", "csrf-token-123", GSON.toJson(okInvoke), "", "", ""));
    assertEquals(409, baselineRes.statusCode(), baselineRes.bodyJson());
    assertTrue(baselineRes.bodyJson().contains("STATIC_HEARTBEAT"));
    assertEquals(0, aisCalls.get());

    // Once PLC heartbeat increments (1 -> 2), Session B with gen 3 succeeds.
    heartbeatCounter.set(2L);
    E1StacksRouteCore.HttpRes firstRes =
        fencedCore.handleInvoke(
            authedReqForSession(
                "sess-B", "POST", "csrf-token-123", GSON.toJson(okInvoke), "", "", ""));
    assertEquals(200, firstRes.statusCode(), firstRes.bodyJson());
    assertEquals(1, aisCalls.get());

    // 3. Static/frozen heartbeat (still 2 -> 2) is rejected with 409 STATIC_HEARTBEAT.
    E1StacksRouteCore.HttpRes staticHbRes =
        fencedCore.handleInvoke(
            authedReqForSession(
                "sess-B", "POST", "csrf-token-123", GSON.toJson(okInvoke), "", "", ""));
    assertEquals(409, staticHbRes.statusCode(), staticHbRes.bodyJson());
    assertTrue(staticHbRes.bodyJson().contains("STATIC_HEARTBEAT"));
    assertEquals(1, aisCalls.get());

    // 4. Non-supervisor force-unlock is rejected with 403 FORBIDDEN; supervisor succeeds and revokes Session B.
    heartbeatCounter.set(3L);
    E1StacksRouteCore.HttpRes forbiddenUnlock =
        fencedCore.handleForceUnlockStation(
            authedReqForSession(
                "sess-op",
                "POST",
                "csrf-token-123",
                "{\"actorId\":\"SPOOFED_ADMIN\",\"reason\":\"Unauthorized\"}",
                "",
                "",
                ""),
            "line-hb");
    assertEquals(403, forbiddenUnlock.statusCode(), forbiddenUnlock.bodyJson());
    assertTrue(forbiddenUnlock.bodyJson().contains("FORBIDDEN"));

    E1StacksRouteCore.HttpRes unlockRes =
        fencedCore.handleForceUnlockStation(
            new E1StacksRouteCore.HttpReq(
                "POST",
                "default",
                "line-hb",
                "csrf-token-123",
                "csrf-token-123",
                true,
                new AisProxyClient.CallerAuth(
                    "sess-sup", "PLANT_SUP1", "", "JDV920", "PLANT_SUPERVISOR"),
                "{\"actorId\":\"SPOOFED_ADMIN\",\"reason\":\"Shift change\"}"),
            "line-hb");
    assertEquals(200, unlockRes.statusCode(), unlockRes.bodyJson());
    assertTrue(unlockRes.bodyJson().contains("PLANT_SUP1"));
    assertFalse(unlockRes.bodyJson().contains("SPOOFED_ADMIN"));
    E1StacksRouteCore.HttpRes afterUnlockRes =
        fencedCore.handleInvoke(
            authedReqForSession(
                "sess-B", "POST", "csrf-token-123", GSON.toJson(okInvoke), "", "", ""));
    assertEquals(409, afterUnlockRes.statusCode(), afterUnlockRes.bodyJson());
    assertTrue(afterUnlockRes.bodyJson().contains("STALE_FENCE_TOKEN"));

    // 5. Compound role string ("OPERATOR, SUPERVISOR") is rejected by exact-token supervisor check.
    E1StacksRouteCore.HttpRes compoundRoleUnlock =
        fencedCore.handleForceUnlockStation(
            new E1StacksRouteCore.HttpReq(
                "POST",
                "default",
                "line-hb",
                "csrf-token-123",
                "csrf-token-123",
                true,
                new AisProxyClient.CallerAuth(
                    "sess-compound", "OP_USER", "", "JDV920", "OPERATOR, SUPERVISOR"),
                "{\"reason\":\"compound\"}"),
            "line-hb");
    assertEquals(403, compoundRoleUnlock.statusCode(), compoundRoleUnlock.bodyJson());

    // 6. Perspective session token binds HTTP station fence acquisition to Perspective session UUID
    //    and atomic executeUnderStationFence enforces the same session + generation.
    String perspectiveUuid = "persp-uuid-999";
    String perspToken = "tok-persp-abc";
    sessionVault.registerPerspectiveSessionToken(perspToken, perspectiveUuid, "HMI_OP1");
    var bound = sessionVault.resolvePerspectiveSessionToken(perspToken);
    assertTrue(bound.isPresent());
    assertEquals(perspectiveUuid, bound.get().perspectiveSessionId());
    E1StacksRouteCore.HttpRes perspAcq =
        fencedCore.handleAcquireStationFence(
            authedReqForSession(
                bound.get().perspectiveSessionId(), "POST", "csrf-token-123", "", "", "", ""),
            "line-hb");
    assertEquals(200, perspAcq.statusCode(), perspAcq.bodyJson());
    long perspGen =
        JsonParser.parseString(perspAcq.bodyJson()).getAsJsonObject().get("generation").getAsLong();
    AtomicLong executed = new AtomicLong(0L);
    String okFenceErr =
        checkpointStore.executeUnderStationFence(
            "line-hb", perspectiveUuid, perspGen, executed::incrementAndGet);
    assertEquals(null, okFenceErr);
    assertEquals(1L, executed.get());
    String wrongGenErr =
        checkpointStore.executeUnderStationFence(
            "line-hb", perspectiveUuid, perspGen + 1L, executed::incrementAndGet);
    assertTrue(wrongGenErr != null && wrongGenErr.contains("STALE_FENCE_TOKEN"));
    assertEquals(1L, executed.get());
    sessionVault.revokePerspectiveSessionToken(perspToken);
    assertTrue(sessionVault.resolvePerspectiveSessionToken(perspToken).isEmpty());
    assertFalse(sessionVault.hasActivePerspectiveTokensForSession(perspectiveUuid));

    // Sibling Perspective delegate token keeps the session active until the last token is revoked.
    sessionVault.registerPerspectiveSessionToken("tok-sib-1", perspectiveUuid, "HMI_OP1");
    sessionVault.registerPerspectiveSessionToken("tok-sib-2", perspectiveUuid, "HMI_OP1");
    sessionVault.revokePerspectiveSessionToken("tok-sib-1");
    assertTrue(sessionVault.hasActivePerspectiveTokensForSession(perspectiveUuid));
    sessionVault.revokePerspectiveSessionToken("tok-sib-2");
    assertFalse(sessionVault.hasActivePerspectiveTokensForSession(perspectiveUuid));

    // Pending PLC ACK outbox persists valueJson alongside scopeKey/attemptId for restart reconciliation.
    var ackRow =
        checkpointStore.recordPendingPlcAck(
            "line-hb",
            "v2|tag-write|stack-1|M30|JDV920|default|Tag1",
            "att-plc-1",
            "ackTag",
            "[default]Ack",
            "ack-seq-1",
            "{\"ok\":true}");
    assertEquals("{\"ok\":true}", ackRow.valueJson());
    var pendingAcks = checkpointStore.listPendingPlcAcks("line-hb");
    assertTrue(
        pendingAcks.stream()
            .anyMatch(
                row ->
                    "att-plc-1".equals(row.attemptId())
                        && "{\"ok\":true}".equals(row.valueJson())));

    // 7. Orderly session shutdown releases station fence so a reconnected session can acquire
    //    without supervisor force-unlock, while advancing generation to fence off old tokens.
    checkpointStore.releaseStationFenceForSession(perspectiveUuid);
    var reconnected = checkpointStore.tryAcquireStationFence("line-hb", "persp-uuid-new");
    assertTrue(reconnected.acquired());
    assertTrue(reconnected.record().generation() > perspGen + 1L);
    String oldSessionErr =
        checkpointStore.executeUnderStationFence(
            "line-hb", perspectiveUuid, perspGen, executed::incrementAndGet);
    assertTrue(oldSessionErr != null && oldSessionErr.contains("STALE_FENCE_TOKEN"));

    // 8. Station fence expires after DEFAULT_STATION_FENCE_TTL_MS so crashed HMIs do not wedge
    //    stations forever, and stationDispatchReadLock serializes forceUnlockStation.
    AtomicLong manualNow = new AtomicLong(1_700_000_000_000L);
    Clock manualClock =
        new Clock() {
          @Override
          public java.time.ZoneId getZone() {
            return ZoneOffset.UTC;
          }

          @Override
          public Clock withZone(java.time.ZoneId zone) {
            return this;
          }

          @Override
          public Instant instant() {
            return Instant.ofEpochMilli(manualNow.get());
          }
        };
    try (CheckpointStore ttlStore =
        new CheckpointStore(tempDir.resolve("ttl-fence.db"), manualClock)) {
      var a = ttlStore.tryAcquireStationFence("line-ttl", "sess-1");
      assertTrue(a.acquired());
      assertFalse(ttlStore.tryAcquireStationFence("line-ttl", "sess-2").acquired());
      manualNow.addAndGet(CheckpointStore.DEFAULT_STATION_FENCE_TTL_MS + 1L);
      String expiredErr =
          ttlStore.executeUnderStationFence(
              "line-ttl", "sess-1", a.record().generation(), () -> {});
      assertTrue(expiredErr != null && expiredErr.contains("STALE_FENCE_TOKEN"));
      var b = ttlStore.tryAcquireStationFence("line-ttl", "sess-2");
      assertTrue(b.acquired());
      assertTrue(b.record().generation() > a.record().generation());
    }
  }
}
