package com.e1pages.ignition.stacks.gateway;

import static com.e1pages.ignition.stacks.gateway.CheckpointStore.MutationOutcome.ALREADY_ADMITTED;
import static com.e1pages.ignition.stacks.gateway.CheckpointStore.MutationOutcome.LOCK_LOST;
import static com.e1pages.ignition.stacks.gateway.CheckpointStore.MutationOutcome.OK;
import static com.e1pages.ignition.stacks.gateway.CheckpointStore.MutationOutcome.REVISION_CONFLICT;
import static java.util.concurrent.TimeUnit.SECONDS;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.e1pages.ignition.stacks.common.ConnectionProfileConfig;
import com.e1pages.ignition.stacks.common.TagAllowlistPolicy;
import com.e1pages.ignition.stacks.gateway.CheckpointStore.LockLease;
import com.e1pages.ignition.stacks.gateway.E1StacksRouteCore.HttpReq;
import com.e1pages.ignition.stacks.gateway.E1StacksRouteCore.HttpRes;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

final class GatewayConcurrencyStressTest {
  private static final int WORKERS = 8;
  private static final int ROUNDS = 16;
  private static final long LEASE_MS = 1_000L;
  private static final int WAIT_SECONDS = 10;
  private static final String STATION = "stress-station";
  private static final String SESSION = "operator%_1";
  private static final String OPERATION = "ORCH_COMPLETE_WO";

  @TempDir Path tempDir;
  private final ExecutorService executor = Executors.newFixedThreadPool(WORKERS);
  private final List<CheckpointStore> stores = new ArrayList<>();
  private final AtomicLong now = new AtomicLong(1_700_000_000_000L);
  private final Clock clock = testClock(ZoneOffset.UTC);

  private Clock testClock(ZoneId zone) {
    return new Clock() {
      @Override
      public ZoneId getZone() {
        return zone;
      }

      @Override
      public Clock withZone(ZoneId otherZone) {
        return testClock(otherZone);
      }

      @Override
      public Instant instant() {
        return Instant.ofEpochMilli(now.get());
      }
    };
  }

  @AfterEach
  void stopWorkersAndCloseStores() throws InterruptedException {
    executor.shutdownNow();
    try {
      assertTrue(executor.awaitTermination(WAIT_SECONDS, SECONDS), "Workers did not terminate");
    } finally {
      stores.forEach(CheckpointStore::close);
    }
  }

  @Test
  void electsOneLeaseHolderAcrossConnectionsAndRejectsLapsedFences() throws Exception {
    openContendingStores();
    CheckpointStore observer = stores.get(0);
    for (int round = 0; round < ROUNDS; round++) {
      String lock = "lease-" + round;
      LockLease first = raceForLease(lock);
      Operation operation = new Operation(lock, lock, first);
      assertEquals(OK, put(observer, operation, null, "r1"));

      now.set(first.expiresAtMs());
      LockLease replacement = raceForLease(lock);
      assertNotEquals(first.fenceToken(), replacement.fenceToken());
      assertEquals(LOCK_LOST, put(observer, operation, "r1", "stale"));
      assertEquals(LOCK_LOST, delete(observer, operation, "r1"));
      Operation takenOver = new Operation(lock, lock, replacement);
      assertEquals(OK, put(observer, takenOver, "r1", "r2"));
      assertEquals("r2", observer.getCheckpointEntry(STATION, lock).orElseThrow().revision());
      assertEquals(OK, delete(observer, takenOver, "r2"));
      assertTrue(observer.getCheckpointEntry(STATION, lock).isEmpty());
    }
  }

  private LockLease raceForLease(String lock) throws Exception {
    List<LockLease> winners =
        race(
                worker ->
                    stores
                        .get(worker)
                        .acquireLockLease(STATION, lock, "worker-" + worker, LEASE_MS))
            .stream()
            .flatMap(Optional::stream)
            .toList();
    assertEquals(1, winners.size(), "Lease winners for " + lock + " at " + now.get());
    return winners.get(0);
  }

  @Test
  void commitsOneCasAndAdmitsOneDispatchAcrossConnections() throws Exception {
    openContendingStores();
    CheckpointStore observer = stores.get(0);
    for (int round = 0; round < ROUNDS; round++) {
      Operation op = acquireOperation(observer, "dispatch-" + round, SESSION + "::client");
      assertEquals(OK, put(observer, op, null, "r1"));

      var writes = race(worker -> put(stores.get(worker), op, "r1", "r2-" + worker));
      assertEquals(1, Collections.frequency(writes, OK), writes.toString());
      assertEquals(
          WORKERS - 1, Collections.frequency(writes, REVISION_CONFLICT), writes.toString());
      String revision = "r2-" + writes.indexOf(OK);
      var persisted = observer.getCheckpointEntry(STATION, op.scope()).orElseThrow();
      assertEquals(revision, persisted.revision());
      assertEquals(pending(op.scope(), revision), persisted.valueJson());

      // Admission must use a lease bound to the new revision after the CAS race.
      observer.releaseLock(STATION, op.lock(), op.lease().ownerId(), op.lease().fenceToken());
      LockLease dispatchLease =
          observer
              .acquireLockLease(
                  STATION,
                  op.lock(),
                  op.lease().ownerId(),
                  LEASE_MS,
                  op.scope(),
                  op.attempt(),
                  revision)
              .orElseThrow();
      var admissions =
          race(
              worker ->
                  stores
                      .get(worker)
                      .admitDurableDispatch(
                          STATION,
                          op.lock(),
                          dispatchLease.ownerId(),
                          dispatchLease.fenceToken(),
                          op.scope(),
                          op.attempt(),
                          revision,
                          OPERATION));
      assertEquals(1, Collections.frequency(admissions, OK), admissions.toString());
      assertEquals(
          WORKERS - 1, Collections.frequency(admissions, ALREADY_ADMITTED), admissions.toString());
      var dispatches = observer.listDispatches(STATION, op.scope());
      assertEquals(1, dispatches.size());
      assertEquals(op.attempt(), dispatches.get(0).attemptId());
      assertEquals(revision, dispatches.get(0).revision());
      assertEquals(dispatchLease.fenceToken(), dispatches.get(0).fenceToken());
      assertEquals("admitted", dispatches.get(0).status());
    }
  }

  private enum Revocation {
    SUPERVISOR,
    SESSION_RELEASE
  }

  @ParameterizedTest
  @EnumSource(Revocation.class)
  void rejectsConcurrentRouteMutationsAfterStationRevocation(Revocation revocation)
      throws Exception {
    CheckpointStore store = openStore();
    for (int round = 0; round < ROUNDS; round++) {
      String prefix = "route/" + round + "/";
      var acquired = store.tryAcquireStationFence(STATION, SESSION);
      assertTrue(acquired.acquired());
      long generation = acquired.record().generation();
      Operation invoke = acquireOperation(store, prefix + "invoke", SESSION + "::client");
      assertEquals(OK, put(store, invoke, null, "r1"));

      // A different session's lease must survive an orderly disconnect. Its owner also matches
      // SESSION if treated as a SQL LIKE pattern.
      Operation other = null;
      if (revocation == Revocation.SESSION_RELEASE) {
        other = acquireOperation(store, prefix + "other", "operatorAB1::client");
      }

      List<Operation> racing = new ArrayList<>();
      List<Operation> after = new ArrayList<>();
      for (int worker = 2; worker < WORKERS; worker++) {
        Operation op = acquireOperation(store, prefix + "race-" + worker, SESSION + "::client");
        Operation probe = acquireOperation(store, prefix + "after-" + worker, SESSION + "::client");
        assertEquals(OK, put(store, op, null, "r1"));
        assertEquals(OK, put(store, probe, null, "r1"));
        racing.add(op);
        after.add(probe);
      }

      CountDownLatch invokeCheckedStation = new CountDownLatch(1);
      CountDownLatch revoked = new CountDownLatch(1);
      E1StacksRouteCore routes =
          routes(
              store,
              paths -> {
                invokeCheckedStation.countDown();
                await(revoked, "station revocation");
                return Map.of("ready", 192);
              });
      race(
          worker -> {
            if (worker == 0) {
              await(invokeCheckedStation, "invoke station precheck");
              if (revocation == Revocation.SUPERVISOR) {
                assertEquals(
                    200,
                    routes
                        .handleForceUnlockStation(
                            request("supervisor", "SUPERVISOR", "POST", new JsonObject()), STATION)
                        .statusCode());
              } else {
                store.releaseStationFenceForSession(SESSION);
              }
              revoked.countDown();
            } else if (worker == 1) {
              assertError(invokeRoute(routes, invoke, generation), "STALE_FENCE_TOKEN");
            } else {
              int index = worker - 2;
              Operation op = racing.get(index);
              Operation probe = after.get(index);
              int kind = worker % 3;
              HttpRes response = checkpointRoute(routes, op, kind);
              if (kind == 1 || response.statusCode() == 200) {
                assertEquals(200, response.statusCode(), response.bodyJson());
              } else {
                assertError(response, "LOCK_LOST");
              }
              await(revoked, "station revocation");
              HttpRes stale = checkpointRoute(routes, probe, kind);
              if (kind == 1) {
                assertEquals(200, stale.statusCode(), stale.bodyJson());
                JsonObject listing = JsonParser.parseString(stale.bodyJson()).getAsJsonObject();
                assertEquals(1, listing.getAsJsonArray("entries").size());
                assertEquals(
                    "r1",
                    listing
                        .getAsJsonArray("entries")
                        .get(0)
                        .getAsJsonObject()
                        .get("revision")
                        .getAsString());
                assertTrue(listing.getAsJsonArray("dispatches").isEmpty());
              } else {
                assertError(stale, "LOCK_LOST");
              }
              if (kind == 0 && response.statusCode() == 200) {
                assertTrue(store.getCheckpointEntry(STATION, op.scope()).isEmpty());
              } else {
                String expected = kind == 2 && response.statusCode() == 200 ? "r2" : "r1";
                assertEquals(
                    expected,
                    store.getCheckpointEntry(STATION, op.scope()).orElseThrow().revision());
              }
            }
            return null;
          });

      var fence = store.getStationFence(STATION).orElseThrow();
      assertEquals(generation + 1, fence.generation());
      assertEquals("", fence.activeSessionId());
      assertTrue(store.listDispatches(STATION, prefix).isEmpty(), "Stale invoke admitted");
      for (Operation probe : after) {
        assertEquals(
            "r1", store.getCheckpointEntry(STATION, probe.scope()).orElseThrow().revision());
      }
      if (other != null) {
        assertTrue(
            store.isLockHeldByFence(
                STATION, other.lock(), other.lease().ownerId(), other.lease().fenceToken()));
      }
    }
  }

  private static E1StacksRouteCore routes(
      CheckpointStore store, E1StacksRouteCore.TagQualityReader reader) {
    // The stale invoke must stop at admission. Its dispatch record also catches any attempt at
    // handoff.
    var profile =
        new ConnectionProfileConfig(
            "default",
            "http://127.0.0.1:1",
            ConnectionProfileConfig.AuthMode.TOKEN,
            "",
            "",
            1_000,
            4_096,
            true,
            "ORCH_",
            "",
            List.of());
    var policy =
        new TagAllowlistPolicy(
            Map.of(
                "ready",
                new TagAllowlistPolicy.DeclaredTag(
                    "ready", "[default]Ready", TagAllowlistPolicy.TagMode.READ, true)));
    return new E1StacksRouteCore(
        new ProfileRegistry(Map.of("default", profile)),
        new AisProxyClient(new AisSessionVault(), store, null),
        store,
        "8.3.11",
        null,
        policy,
        reader);
  }

  private static HttpRes invokeRoute(E1StacksRouteCore routes, Operation op, long generation) {
    JsonObject body = op.fence();
    body.addProperty("mode", "mutation");
    body.addProperty("name", OPERATION);
    body.addProperty("revision", "r1");
    body.addProperty("stationFenceGeneration", generation);
    return routes.handleInvoke(request(SESSION, "OPERATOR", "POST", body));
  }

  private static HttpRes checkpointRoute(E1StacksRouteCore routes, Operation op, int kind) {
    JsonObject body = op.fence();
    body.addProperty("expectedRevision", "r1");
    return switch (kind) {
      case 0 ->
          routes.handleDeleteCheckpoint(
              request(SESSION, "OPERATOR", "DELETE", body), STATION, op.scope());
      case 1 ->
          routes.handleListCheckpoints(
              request(SESSION, "OPERATOR", "GET", body), STATION, op.scope());
      case 2 -> {
        body.addProperty("nextRevision", "r2");
        body.addProperty("value", pending(op.scope(), "r2"));
        yield routes.handlePutCheckpoint(
            request(SESSION, "OPERATOR", "PUT", body), STATION, op.scope());
      }
      default -> throw new AssertionError("Unknown route index " + kind);
    };
  }

  private static HttpReq request(String session, String role, String method, JsonObject body) {
    return new HttpReq(
        method,
        "default",
        STATION,
        "csrf",
        "csrf",
        true,
        new AisProxyClient.CallerAuth(session, session, "", "JDV920", role),
        body.toString());
  }

  private static void assertError(HttpRes response, String code) {
    assertEquals(409, response.statusCode(), response.bodyJson());
    assertEquals(
        code,
        JsonParser.parseString(response.bodyJson()).getAsJsonObject().get("error").getAsString());
  }

  private void openContendingStores() {
    for (int worker = 0; worker < WORKERS; worker++) {
      openStore();
    }
  }

  private CheckpointStore openStore() {
    CheckpointStore store = new CheckpointStore(tempDir.resolve("stress.db"), clock);
    stores.add(store);
    assertTrue(store.isReady());
    return store;
  }

  private static Operation acquireOperation(CheckpointStore store, String scope, String owner) {
    return new Operation(
        scope,
        scope,
        store.acquireLockLease(STATION, scope, owner, LEASE_MS, scope, scope, "").orElseThrow());
  }

  private static CheckpointStore.MutationOutcome put(
      CheckpointStore store, Operation op, String expected, String next) {
    return store.putCheckpointCasFenced(
        STATION,
        op.scope(),
        pending(op.scope(), next),
        expected,
        next,
        op.lock(),
        op.lease().ownerId(),
        op.lease().fenceToken(),
        op.attempt());
  }

  private static CheckpointStore.MutationOutcome delete(
      CheckpointStore store, Operation op, String revision) {
    return store.deleteCheckpointCasFenced(
        STATION, op.scope(), revision, op.lock(), op.lease().ownerId(), op.lease().fenceToken());
  }

  private static String pending(String attempt, String revision) {
    JsonObject value = new JsonObject();
    value.addProperty("status", "pending");
    value.addProperty("attemptId", attempt);
    value.addProperty("revision", revision);
    return value.toString();
  }

  private record Operation(String lock, String scope, LockLease lease) {
    String attempt() {
      return scope;
    }

    JsonObject fence() {
      JsonObject body = new JsonObject();
      body.addProperty("lockName", lock);
      body.addProperty("lockOwnerId", lease.ownerId());
      body.addProperty("lockFenceToken", lease.fenceToken());
      body.addProperty("scopeKey", scope);
      body.addProperty("attemptId", attempt());
      return body;
    }
  }

  @FunctionalInterface
  private interface Worker<T> {
    T run(int index) throws Exception;
  }

  private <T> List<T> race(Worker<T> work) throws Exception {
    CyclicBarrier start = new CyclicBarrier(WORKERS);
    List<Future<T>> futures = new ArrayList<>();
    for (int worker = 0; worker < WORKERS; worker++) {
      int index = worker;
      futures.add(
          executor.submit(
              () -> {
                start.await(WAIT_SECONDS, SECONDS);
                return work.run(index);
              }));
    }
    List<T> results = new ArrayList<>();
    for (Future<T> future : futures) {
      results.add(future.get(WAIT_SECONDS + 5, SECONDS));
    }
    return results;
  }

  private static void await(CountDownLatch latch, String purpose) throws InterruptedException {
    assertTrue(latch.await(WAIT_SECONDS, SECONDS), "Timed out waiting for " + purpose);
  }
}
