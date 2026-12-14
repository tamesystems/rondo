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
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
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
    E1StacksRouteCore.HttpRes acquired =
        routeCore.handleAcquireLock(
            authedReq("POST", "csrf-token-123", "{\"ownerId\":\"frame-2:1\"}"),
            "line-1",
            "bulk-wo");
    assertEquals(200, acquired.statusCode());
    JsonObject leaseA = JsonParser.parseString(acquired.bodyJson()).getAsJsonObject();
    String ownerA = leaseA.get("ownerId").getAsString();
    String fenceA = leaseA.get("fenceToken").getAsString();
    assertTrue(ownerA.startsWith("sess-1::"));
    assertTrue(fenceA.startsWith("ft-"));

    // Cross-session collision check: a DIFFERENT Perspective session sending the EXACT same
    // client ownerId ("frame-2:1") MUST be rejected with 409 LOCKED!
    assertEquals(
        409,
        routeCore
            .handleAcquireLock(
                authedReqForSession(
                    "sess-2", "POST", "csrf-token-123", "{\"ownerId\":\"frame-2:1\"}", "", "", ""),
                "line-1",
                "bulk-wo")
            .statusCode());

    // Even the SAME session attempting a fresh acquire while unexpired MUST fail closed (no re-entry).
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

    // Gateway-side lease check at dispatch blocks stale fenceToken, missing fenceToken, and foreign session before AIS.
    String staleFenceDispatch =
        """
        {
          "kind": "orchestration",
          "stationKey": "line-1",
          "lockName": "bulk-wo",
          "lockOwnerId": "%s",
          "lockFenceToken": "ft-stale",
          "name": "ORCH_WO_COMPLETE",
          "payload": {}
        }
        """
            .formatted(ownerA);
    E1StacksRouteCore.HttpRes denied =
        routeCore.handleInvoke(authedReq("POST", "csrf-token-123", staleFenceDispatch));
    assertEquals(409, denied.statusCode());
    assertTrue(denied.bodyJson().contains("LOCK_LOST"));
    assertEquals(
        0, aisCalls.get(), "Dispatch must be aborted before contacting AIS when lease fence is stale.");

    // Foreign session presenting ownerA + fenceA is also rejected before AIS.
    String validDispatch =
        """
        {
          "kind": "orchestration",
          "stationKey": "line-1",
          "lockName": "bulk-wo",
          "lockOwnerId": "%s",
          "lockFenceToken": "%s",
          "name": "ORCH_WO_COMPLETE",
          "payload": {}
        }
        """
            .formatted(ownerA, fenceA);
    assertEquals(
        409,
        routeCore
            .handleInvoke(
                authedReqForSession(
                    "sess-2", "POST", "csrf-token-123", validDispatch, "", "", ""))
            .statusCode());
    assertEquals(0, aisCalls.get());

    // Fenced checkpoint PUT/DELETE rejects stale fenceToken without mutating SQLite, and accepts active fenceToken.
    E1StacksRouteCore.HttpRes badPut =
        routeCore.handlePutCheckpoint(
            authedReqForSession(
                "sess-1",
                "PUT",
                "csrf-token-123",
                "{\"value\":\"stale-write\"}",
                "bulk-wo",
                "ft-stale",
                ownerA),
            "line-1",
            "cp-fenced");
    assertEquals(409, badPut.statusCode());
    assertTrue(checkpointStore.getCheckpoint("line-1", "cp-fenced").isEmpty());

    E1StacksRouteCore.HttpRes okPut =
        routeCore.handlePutCheckpoint(
            authedReqForSession(
                "sess-1",
                "PUT",
                "csrf-token-123",
                "{\"value\":\"active-write\"}",
                "bulk-wo",
                fenceA,
                ownerA),
            "line-1",
            "cp-fenced");
    assertEquals(200, okPut.statusCode());
    assertEquals(Optional.of("active-write"), checkpointStore.getCheckpoint("line-1", "cp-fenced"));

    E1StacksRouteCore.HttpRes badDel =
        routeCore.handleDeleteCheckpoint(
            authedReqForSession(
                "sess-1", "DELETE", "csrf-token-123", "", "bulk-wo", "ft-stale", ownerA),
            "line-1",
            "cp-fenced");
    assertEquals(409, badDel.statusCode());
    assertEquals(Optional.of("active-write"), checkpointStore.getCheckpoint("line-1", "cp-fenced"));

    // Active lease owner proceeds normally on AIS invoke.
    E1StacksRouteCore.HttpRes allowed =
        routeCore.handleInvoke(authedReq("POST", "csrf-token-123", validDispatch));
    assertEquals(200, allowed.statusCode());
    assertEquals(1, aisCalls.get());

    // After release, old fenceToken is rejected on both AIS invoke and checkpoint writes.
    assertEquals(
        200,
        routeCore
            .handleReleaseLock(
                authedReq("DELETE", "csrf-token-123", ""), "line-1", "bulk-wo", ownerA, fenceA)
            .statusCode());
    assertEquals(
        409, routeCore.handleInvoke(authedReq("POST", "csrf-token-123", validDispatch)).statusCode());
    assertEquals(
        409,
        routeCore
            .handleDeleteCheckpoint(
                authedReqForSession(
                    "sess-1", "DELETE", "csrf-token-123", "", "bulk-wo", fenceA, ownerA),
                "line-1",
                "cp-fenced")
            .statusCode());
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
      assertFalse(
          timedStore.putCheckpointFenced(
              "line-1",
              "cp-1",
              "{\"stale\":true}",
              "op-lock",
              leaseA.get().ownerId(),
              leaseA.get().fenceToken()));
      assertTrue(timedStore.getCheckpoint("line-1", "cp-1").isEmpty());

      Optional<CheckpointStore.LockLease> leaseB =
          timedStore.acquireLockLease("line-1", "op-lock", "sess-2::nonce-b", 5_000L);
      assertTrue(leaseB.isPresent());
      assertFalse(leaseA.get().fenceToken().equals(leaseB.get().fenceToken()));

      // Lapsed lease A cannot renew, write checkpoints, or release lease B.
      assertFalse(
          timedStore.renewLock(
              "line-1", "op-lock", leaseA.get().ownerId(), leaseA.get().fenceToken(), 5_000L));
      assertFalse(
          timedStore.putCheckpointFenced(
              "line-1",
              "cp-1",
              "{\"stale\":true}",
              "op-lock",
              leaseA.get().ownerId(),
              leaseA.get().fenceToken()));
      timedStore.releaseLock("line-1", "op-lock", leaseA.get().ownerId(), leaseA.get().fenceToken());
      assertTrue(
          timedStore.isLockHeldByFence(
              "line-1", "op-lock", leaseB.get().ownerId(), leaseB.get().fenceToken()));

      // Active lease B writes checkpoint cleanly.
      assertTrue(
          timedStore.putCheckpointFenced(
              "line-1",
              "cp-1",
              "{\"owner\":\"B\"}",
              "op-lock",
              leaseB.get().ownerId(),
              leaseB.get().fenceToken()));
      assertEquals(Optional.of("{\"owner\":\"B\"}"), timedStore.getCheckpoint("line-1", "cp-1"));
    }
  }
}
