package com.e1pages.ignition.stacks.gateway;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.e1pages.ignition.stacks.common.ConnectionProfileConfig;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class GatewaySafetyIntegrationTest {

  @TempDir Path tempDir;

  private HttpServer mockAis;
  private CheckpointStore checkpointStore;
  private AisSessionVault sessionVault;
  private E1StacksRouteCore routeCore;
  private final AtomicInteger aisCalls = new AtomicInteger(0);
  private final AtomicReference<String> observedCheckpointMidFlight = new AtomicReference<>("");
  private volatile int nextStatus = 200;
  private volatile String nextBody = "{\"jde__status\":\"SUCCESS\",\"orderNumber\":\"240118\"}";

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
            "");
    ProfileRegistry registry = new ProfileRegistry(Map.of("default", profile));
    AisProxyClient proxy = new AisProxyClient(sessionVault, checkpointStore, null);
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
    return new E1StacksRouteCore.HttpReq(
        method,
        "default",
        "line-1",
        csrf,
        "csrf-token-123",
        true,
        new AisProxyClient.CallerAuth("sess-1", "JDE_OP", "", "JDV920", "*ALL"),
        body);
  }

  @Test
  void checkpointEndpointPersistsAcrossReopenAndProxyDoesNotScribbleCheckpoints() {
    assertEquals("wal", checkpointStore.readJournalMode().toLowerCase());
    assertEquals(2, checkpointStore.readSynchronousMode());

    String journalJson = "{\"schemaVersion\":1,\"status\":\"pending\",\"attemptId\":\"a-1\"}";
    E1StacksRouteCore.HttpRes putRes =
        routeCore.handlePutCheckpoint(
            authedReq("PUT", "csrf-token-123", "{\"value\":" + new com.inductiveautomation.ignition.common.gson.Gson().toJson(journalJson) + "}"),
            "line-1",
            "e1-stacks.mutation-checkpoint.wo-complete");
    assertEquals(200, putRes.statusCode());

    // Invoking AIS with a legacy checkpointKey field must NOT overwrite or scribble into checkpoints.
    String invokeBody =
        """
        {
          "kind": "orchestration",
          "connectionProfile": "default",
          "stationKey": "line-1",
          "checkpointKey": "e1-stacks.pending.wo-complete",
          "name": "ORCH_WO_COMPLETE",
          "payload": { "WorkOrder": "00480102", "QtyCompleted": "0" }
        }
        """;
    E1StacksRouteCore.HttpRes res =
        routeCore.handleInvoke(authedReq("POST", "csrf-token-123", invokeBody));
    assertEquals(200, res.statusCode());
    assertTrue(checkpointStore.getCheckpoint("line-1", "e1-stacks.pending.wo-complete").isEmpty());

    // Reopen SQLite from disk to prove durability across Gateway restarts.
    checkpointStore.close();
    checkpointStore = new CheckpointStore(tempDir.resolve("checkpoints.db"));
    Optional<String> persisted =
        checkpointStore.getCheckpoint("line-1", "e1-stacks.mutation-checkpoint.wo-complete");
    assertTrue(persisted.isPresent());
    assertEquals(journalJson, persisted.get());
  }

  @Test
  void leaseRenewalAndGatewayDispatchLeaseGuardFailClosed() {
    assertEquals(
        200,
        routeCore
            .handleAcquireLock(
                authedReq("POST", "csrf-token-123", "{\"ownerId\":\"tab-A\"}"),
                "line-1",
                "bulk-wo")
            .statusCode());

    // Active owner can renew; foreign owner receives 409 LOCK_LOST.
    assertEquals(
        200,
        routeCore
            .handleRenewLock(
                authedReq("POST", "csrf-token-123", "{\"ownerId\":\"tab-A\"}"),
                "line-1",
                "bulk-wo")
            .statusCode());
    assertEquals(
        409,
        routeCore
            .handleRenewLock(
                authedReq("POST", "csrf-token-123", "{\"ownerId\":\"tab-B\"}"),
                "line-1",
                "bulk-wo")
            .statusCode());

    // Gateway-side lease check at dispatch blocks stale/foreign owner before calling AIS.
    String staleDispatch =
        """
        {
          "kind": "orchestration",
          "stationKey": "line-1",
          "lockName": "bulk-wo",
          "lockOwnerId": "tab-B",
          "name": "ORCH_WO_COMPLETE",
          "payload": {}
        }
        """;
    E1StacksRouteCore.HttpRes denied =
        routeCore.handleInvoke(authedReq("POST", "csrf-token-123", staleDispatch));
    assertEquals(409, denied.statusCode());
    assertTrue(denied.bodyJson().contains("LOCK_LOST"));
    assertEquals(0, aisCalls.get(), "Dispatch must be aborted before contacting AIS when lease is lost.");

    // Active lease owner proceeds normally.
    String validDispatch =
        """
        {
          "kind": "orchestration",
          "stationKey": "line-1",
          "lockName": "bulk-wo",
          "lockOwnerId": "tab-A",
          "name": "ORCH_WO_COMPLETE",
          "payload": {}
        }
        """;
    E1StacksRouteCore.HttpRes allowed =
        routeCore.handleInvoke(authedReq("POST", "csrf-token-123", validDispatch));
    assertEquals(200, allowed.statusCode());
    assertEquals(1, aisCalls.get());
  }

  @Test
  void http5xxAndOversizedRepliesSettleToUnknownWithoutRetrying() {
    nextStatus = 500;
    nextBody = "{\"message\":\"JDE internal error\"}";
    String invokeBody =
        """
        {
          "kind": "orchestration",
          "stationKey": "line-1",
          "checkpointKey": "e1-stacks.pending.wo-500",
          "name": "ORCH_WO_COMPLETE",
          "payload": {}
        }
        """;
    E1StacksRouteCore.HttpRes res =
        routeCore.handleInvoke(authedReq("POST", "csrf-token-123", invokeBody));
    assertEquals(502, res.statusCode());
    assertEquals(1, aisCalls.get(), "Uncertain 5xx write must never auto-retry.");
    assertTrue(res.bodyJson().contains("\"outcome\":\"unknown\""));

    // Oversized body (> 4096 bytes) also maps cleanly to OutcomeUnknown.
    nextStatus = 200;
    nextBody = "\"" + "X".repeat(6_000) + "\"";
    E1StacksRouteCore.HttpRes oversize =
        routeCore.handleInvoke(authedReq("POST", "csrf-token-123", invokeBody));
    assertEquals(502, oversize.statusCode());
    assertTrue(oversize.bodyJson().contains("OUTCOME_UNKNOWN"));
  }

  @Test
  void jdeWarningPassesThroughForClientOutcomeClassification() {
    nextStatus = 200;
    nextBody = "{\"jde__status\":\"WARNING\",\"jde__simpleMessage\":\"Continue on error triggered\"}";
    E1StacksRouteCore.HttpRes res =
        routeCore.handleInvoke(
            authedReq(
                "POST",
                "csrf-token-123",
                "{\"kind\":\"orchestration\",\"name\":\"ORCH_WO_COMPLETE\",\"payload\":{}}"));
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
                "{\"kind\":\"orchestration\",\"name\":\"ORCH_WO_COMPLETE\",\"payload\":{}}"));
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
                "{\"kind\":\"orchestration\",\"name\":\"ORCH_WO_COMPLETE\",\"payload\":{}}"));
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
}
