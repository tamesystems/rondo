package com.e1pages.ignition.stacks.gateway;

import static com.e1pages.ignition.stacks.gateway.CheckpointStore.MutationOutcome.ALREADY_ADMITTED;
import static com.e1pages.ignition.stacks.gateway.CheckpointStore.MutationOutcome.LOCK_LOST;
import static com.e1pages.ignition.stacks.gateway.CheckpointStore.MutationOutcome.OK;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.e1pages.ignition.stacks.gateway.CheckpointStore.CheckpointEntry;
import com.e1pages.ignition.stacks.gateway.CheckpointStore.LockLease;
import com.e1pages.ignition.stacks.gateway.CheckpointStore.MutationOutcome;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * Replays the JSONL emitted by DurableProtocolTraceRecorder in the TypeScript conformance suite.
 * The Gateway provides fenced CAS and dispatch receipts. The adapter supplies the journal commands
 * and a fake remote, then reads the actual SQLite checkpoint, leases, and receipts.
 */
final class JavaProtocolTraceReplayTest {
  private static final String STATION = "protocol-station";
  private static final String SCOPE = "protocol-scope";
  private static final String OPERATION = "ORCH_COMPLETE_WO";
  private static final long EPOCH = 1_700_000_000_000L;
  private static final long LEASE_MS = 1_000L;
  private static final String LIVE = "memory-live-reconcile-and-stale-ack";

  @TempDir Path tempDir;

  @ParameterizedTest(name = "{0}")
  @ValueSource(
      strings = {
        LIVE,
        "memory-settle-write-fail-and-lost-reply",
        "memory-quarantined-blocked-and-cleared",
        "remote-commit-after-crash"
      })
  void replaysRecordedDurableEffectsProtocol(String name) throws IOException {
    try (Replay replay = new Replay(tempDir.resolve("replay.db"))) {
      replay.assertClaimBeforeOwnershipIsRejected();
      replay.run(name, readTrace(name));
    }
  }

  @Test
  void rejectsTraceExpectingADuplicateDispatchToSucceed() throws IOException {
    List<JsonObject> trace = new ArrayList<>(readTrace(LIVE));
    int firstDispatch = 2;
    assertEquals("DISPATCH_A", field(trace.get(firstDispatch).getAsJsonObject("event"), "type"));
    JsonObject duplicate = trace.get(firstDispatch).deepCopy();
    duplicate.addProperty("seq", firstDispatch + 2);
    trace.set(firstDispatch + 1, duplicate);

    try (Replay replay = new Replay(tempDir.resolve("duplicate.db"))) {
      AssertionError failure = assertThrows(AssertionError.class, () -> replay.run(LIVE, trace));
      assertTrue(
          failure.getMessage().contains("#4 DISPATCH_A returned " + ALREADY_ADMITTED),
          failure.getMessage());
      assertEquals(1, replay.store.listDispatches(STATION, SCOPE).size());
    }
  }

  private static List<JsonObject> readTrace(String name) throws IOException {
    String resource = "/durable-effects-traces/" + name + ".jsonl";
    var stream = JavaProtocolTraceReplayTest.class.getResourceAsStream(resource);
    assertNotNull(stream, resource);
    try (var reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
      JsonObject header = JsonParser.parseString(reader.readLine()).getAsJsonObject();
      assertEquals("stately.trace.v1", field(header, "format"));
      assertEquals(name, field(header, "name"));
      assertEquals(
          "packages/durable-effects/src/protocol-conformance.test.ts", field(header, "source"));
      return reader.lines().map(line -> JsonParser.parseString(line).getAsJsonObject()).toList();
    }
  }

  private record Ownership(String lock, String owner, String fence) {
    Ownership(String lock, LockLease lease) {
      this(lock, lease.ownerId(), lease.fenceToken());
    }
  }

  private static final class Replay implements AutoCloseable {
    private final Path db;
    private final Map<String, Ownership> leases = new HashMap<>();
    private final Map<String, String> dispatched = new HashMap<>();
    private final Set<String> remoteCommits = new HashSet<>();
    private CheckpointStore store;
    private long now = EPOCH;
    private int lastRevision;
    private int seq;

    Replay(Path db) {
      this.db = db;
      reopen();
    }

    void assertClaimBeforeOwnershipIsRejected() {
      var absent = new Ownership("A", "A", "no-issued-fence");
      assertEquals(LOCK_LOST, write(absent, "", "pending", "a1-unowned", "r1"));
      assertTrue(store.getCheckpointEntry(STATION, SCOPE).isEmpty());
    }

    void run(String name, List<JsonObject> steps) {
      assertFalse(steps.isEmpty(), name);
      for (JsonObject step : steps) {
        assertEquals(++seq, step.get("seq").getAsInt(), name + " sequence");
        JsonObject event = step.getAsJsonObject("event");
        String type = field(event, "type");
        String label = name + " #" + seq + " " + type;
        JsonObject expect = step.getAsJsonObject("expect");
        Optional<CheckpointEntry> before = store.getCheckpointEntry(STATION, SCOPE);
        MutationOutcome outcome = apply(type, event, before);
        assertEquals(
            expect.get("ignored").getAsBoolean(), outcome != OK, label + " returned " + outcome);
        Optional<CheckpointEntry> after = store.getCheckpointEntry(STATION, SCOPE);
        if (outcome != OK) {
          assertEquals(before, after, label + " modified a checkpoint that was rejected");
        }
        assertRevision(type, outcome, before, after, label);
        assertContext(expect.getAsJsonObject("context"), after, label);
      }
      assertFalse(held("A"), name + " left A's fence live");
      assertFalse(held("B"), name + " left B's fence live");
    }

    private MutationOutcome apply(String type, JsonObject event, Optional<CheckpointEntry> before) {
      String actor = type.substring(type.length() - 1);
      assertTrue(Set.of("A", "B").contains(actor), "Unknown actor in " + type);
      String command = type.substring(0, type.length() - 2);
      String oldRevision = before.map(CheckpointEntry::revision).orElse("");
      String attempt = before.map(row -> field(value(row), "attemptId")).orElse("none");
      String status = before.map(row -> field(value(row), "status")).orElse("none");
      String token = event.has("token") ? field(event, "token") : "match";
      assertTrue(Set.of("match", "stale").contains(token), type);
      String expected = token.equals("stale") ? "stale." + oldRevision : oldRevision;
      return switch (command) {
        case "OWNERSHIP_ACQUIRED" -> {
          var lease = store.acquireLockLease(STATION, actor, actor, LEASE_MS).orElseThrow();
          leases.put(actor, new Ownership(actor, lease));
          yield OK;
        }
        case "OWNERSHIP_RELEASED" -> {
          assertTrue(held(actor), type);
          var lease = leases.get(actor);
          store.releaseLock(STATION, lease.lock(), lease.owner(), lease.fence());
          yield OK;
        }
        case "CLAIM" -> {
          // Blocking records require reconciliation or explicit clear. A fresh claim uses
          // create-only CAS; replacing a terminal receipt uses its observed revision.
          String claimRevision =
              Set.of("confirmed", "rejected").contains(status) ? oldRevision : "";
          String claimAttempt = actor.toLowerCase(java.util.Locale.ROOT) + "1-" + seq;
          yield write(leases.get(actor), claimRevision, "pending", claimAttempt, "r1");
        }
        case "DISPATCH" -> dispatch(actor, attempt, oldRevision);
        case "SETTLE_CONFIRM", "SETTLE_WRITE_FAIL", "SETTLE_UNCERTAIN_REMOTE_COMMIT" -> {
          assertTrue(dispatched.containsKey(attempt), type + " requires a durable send");
          if (token.equals("match")) {
            commitRemote(attempt);
            String dispatchStatus =
                command.equals("SETTLE_UNCERTAIN_REMOTE_COMMIT") ? "uncertain" : "completed";
            store.recordDispatchOutcome(
                STATION, SCOPE, attempt, dispatched.get(attempt), dispatchStatus);
            assertEquals(
                dispatchStatus, store.getDispatch(STATION, SCOPE, attempt).orElseThrow().status());
          }
          if (command.equals("SETTLE_WRITE_FAIL")) {
            // The recorded local write failure left the pending row and remote commit intact.
            yield OK;
          }
          var lease = leases.get(actor);
          assertEquals(LOCK_LOST, write(lease, oldRevision, "confirmed", attempt + "-stale", "r2"));
          String nextStatus = command.equals("SETTLE_CONFIRM") ? "confirmed" : "uncertain";
          yield write(lease, expected, nextStatus, attempt, "r2");
        }
        case "CRASH" -> {
          assertTrue(held(actor), type);
          // A Gateway restart preserves the row and the admitted dispatch. An orphaned lease
          // lapses on its deadline, allowing a reconciler to take the same operation lock.
          store.close();
          now += LEASE_MS;
          reopen();
          yield OK;
        }
        case "REMOTE_COMMIT_AFTER_CRASH" -> {
          assertFalse(held(actor), type);
          commitRemote(attempt);
          yield OK;
        }
        case "RESTART" -> {
          assertFalse(held(actor), type);
          yield OK;
        }
        case "RECONCILE_CONFIRM",
                "RECONCILE_UNKNOWN",
                "CLEAR_SETTLED",
                "CLEAR_QUARANTINED",
                "QUARANTINE" ->
            reconcile(command, actor, attempt, expected);
        default -> throw new AssertionError("Unsupported protocol event " + type);
      };
    }

    private MutationOutcome dispatch(String actor, String attempt, String revision) {
      var lease = leases.get(actor);
      MutationOutcome result =
          store.admitDurableDispatch(
              STATION,
              lease.lock(),
              lease.owner(),
              lease.fence(),
              SCOPE,
              attempt,
              revision,
              OPERATION);
      if (result == OK) {
        assertNull(
            dispatched.putIfAbsent(attempt, revision),
            "Duplicate dispatch admitted for " + attempt);
        var receipt = store.getDispatch(STATION, SCOPE, attempt).orElseThrow();
        assertEquals(lease.fence(), receipt.fenceToken());
        assertEquals("admitted", receipt.status());
      }
      return result;
    }

    private MutationOutcome reconcile(
        String command, String actor, String attempt, String expected) {
      String lock = recordOwner(attempt);
      var temporary = store.acquireLockLease(STATION, lock, actor + "-recovery", LEASE_MS);
      if (temporary.isEmpty()) {
        return LOCK_LOST;
      }
      var lease = new Ownership(lock, temporary.orElseThrow());
      try {
        return switch (command) {
          case "QUARANTINE" -> write(lease, expected, "quarantined", "none", "r1");
          case "RECONCILE_CONFIRM" -> {
            assertTrue(remoteCommits.contains(attempt), "Confirmation requires remote commit");
            yield write(lease, expected, "confirmed", attempt, "r2");
          }
          case "RECONCILE_UNKNOWN" -> write(lease, expected, "uncertain", attempt, "r2");
          case "CLEAR_SETTLED", "CLEAR_QUARANTINED" ->
              store.deleteCheckpointCasFenced(
                  STATION, SCOPE, expected, lock, lease.owner(), lease.fence());
          default -> throw new AssertionError(command);
        };
      } finally {
        store.releaseLock(STATION, lock, lease.owner(), lease.fence());
      }
    }

    private MutationOutcome write(
        Ownership lease, String expected, String status, String attempt, String modelRevision) {
      var value = new JsonObject();
      value.addProperty("status", status);
      value.addProperty("attemptId", attempt);
      String revision = modelRevision + "." + seq;
      value.addProperty("revision", revision);
      return store.putCheckpointCasFenced(
          STATION,
          SCOPE,
          value.toString(),
          expected,
          revision,
          lease.lock(),
          lease.owner(),
          lease.fence(),
          attempt);
    }

    private boolean held(String actor) {
      var lease = leases.get(actor);
      return lease != null
          && store.isLockHeldByFence(STATION, lease.lock(), lease.owner(), lease.fence());
    }

    private void commitRemote(String attempt) {
      var receipt = store.getDispatch(STATION, SCOPE, attempt).orElseThrow();
      assertEquals(
          receipt.revision(),
          dispatched.get(attempt),
          "Remote commit requires an admitted attempt");
      remoteCommits.add(attempt);
    }

    private void assertRevision(
        String type,
        MutationOutcome outcome,
        Optional<CheckpointEntry> before,
        Optional<CheckpointEntry> after,
        String label) {
      if (outcome != OK) {
        return;
      }
      String command = type.substring(0, type.length() - 2);
      if (Set.of(
              "CLAIM",
              "SETTLE_CONFIRM",
              "SETTLE_UNCERTAIN_REMOTE_COMMIT",
              "QUARANTINE",
              "RECONCILE_CONFIRM",
              "RECONCILE_UNKNOWN")
          .contains(command)) {
        CheckpointEntry entry = after.orElseThrow();
        assertEquals(entry.revision(), field(value(entry), "revision"), label);
        String[] revision = entry.revision().split("\\.");
        int nextRevision = Integer.parseInt(revision[1]);
        assertEquals(seq, nextRevision, label);
        assertTrue(
            nextRevision > lastRevision, label + " reused or rolled back a persisted revision");
        lastRevision = nextRevision;
      } else if (command.startsWith("CLEAR_")) {
        assertTrue(after.isEmpty(), label + " failed to clear the checkpoint");
      } else {
        assertEquals(before, after, label + " unexpectedly changed the checkpoint");
      }
    }

    private void assertContext(JsonObject context, Optional<CheckpointEntry> row, String label) {
      String attempt = row.map(entry -> field(value(entry), "attemptId")).orElse("none");
      String status = row.map(entry -> field(value(entry), "status")).orElse("none");
      String revision = row.map(entry -> entry.revision().split("\\.")[0]).orElse("r0");
      assertEquals(field(context, "recordStatus"), status, label + " record status");
      assertEquals(field(context, "recordOwner"), recordOwner(attempt), label + " record owner");
      assertEquals(
          field(context, "recordAttempt"), attempt.split("-")[0], label + " record attempt");
      assertEquals(field(context, "recordRevision"), revision, label + " record revision");
      assertEquals(field(context, "holdsA"), yesNo(held("A")), label + " lease A");
      assertEquals(field(context, "holdsB"), yesNo(held("B")), label + " lease B");
      assertEquals(
          field(context, "remoteCommitted"), yesNo(remoteCommits.contains(attempt)), label);
      assertEquals(
          dispatched.size(), store.listDispatches(STATION, SCOPE).size(), label + " receipts");
    }

    private void reopen() {
      store = new CheckpointStore(db, Clock.fixed(Instant.ofEpochMilli(now), ZoneOffset.UTC));
      assertTrue(store.isReady());
    }

    @Override
    public void close() {
      store.close();
    }
  }

  private static String recordOwner(String attempt) {
    return switch (attempt.split("-")[0]) {
      case "a1" -> "A";
      case "b1" -> "B";
      case "none" -> "none";
      default -> throw new AssertionError("Unknown persisted attempt " + attempt);
    };
  }

  private static JsonObject value(CheckpointEntry entry) {
    return JsonParser.parseString(entry.valueJson()).getAsJsonObject();
  }

  private static String field(JsonObject object, String key) {
    return object.get(key).getAsString();
  }

  private static String yesNo(boolean condition) {
    return condition ? "yes" : "no";
  }
}
