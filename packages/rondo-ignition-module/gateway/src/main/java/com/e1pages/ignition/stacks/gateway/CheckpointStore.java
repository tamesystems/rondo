package com.e1pages.ignition.stacks.gateway;

import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import java.io.Closeable;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Clock;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.ReentrantLock;
import java.util.concurrent.locks.ReentrantReadWriteLock;

/**
 * Durable Ignition Gateway SQLite store ({@code journal_mode=WAL}, {@code synchronous=FULL}) for
 * revision-checked pre-dispatch mutation checkpoints, native prefix listing, operation-bound
 * fenced leases, and atomic durable AIS dispatch admission.
 */
public final class CheckpointStore implements Closeable {

  static final String SESSION_OWNER_SEP = "::";
  public static final long DEFAULT_LOCK_TTL_MS = 120_000L;
  public static final long DEFAULT_STATION_FENCE_TTL_MS = 120_000L;

  public record LockLease(
      String ownerId,
      String fenceToken,
      long expiresAtMs,
      String scopeKey,
      String attemptId,
      String checkpointRevision) {
    public LockLease(String ownerId, String fenceToken, long expiresAtMs) {
      this(ownerId, fenceToken, expiresAtMs, "", "", "");
    }
  }

  public record CheckpointEntry(
      String storageKey, String valueJson, String revision, long updatedAtMs) {}

  public record DispatchRecord(
      String scopeKey,
      String attemptId,
      String revision,
      String fenceToken,
      String operationName,
      String status,
      long admittedAtMs,
      long updatedAtMs) {}

  public record PlcAckOutboxRecord(
      String stationKey,
      String scopeKey,
      String attemptId,
      String tagKey,
      String tagPath,
      String ackSeqId,
      String status,
      long createdAtMs,
      long updatedAtMs,
      String valueJson) {
    public PlcAckOutboxRecord(
        String stationKey,
        String scopeKey,
        String attemptId,
        String tagKey,
        String tagPath,
        String ackSeqId,
        String status,
        long createdAtMs,
        long updatedAtMs) {
      this(
          stationKey,
          scopeKey,
          attemptId,
          tagKey,
          tagPath,
          ackSeqId,
          status,
          createdAtMs,
          updatedAtMs,
          "null");
    }
  }

  public record StationFenceRecord(
      String stationKey, String activeSessionId, long generation, long updatedAtMs) {}

  public record StationFenceAcquireResult(
      boolean acquired, StationFenceRecord record, String conflictSessionId) {}

  public enum HeartbeatCheckStatus {
    INCREMENTED,
    BASELINE_PENDING,
    NON_POSITIVE,
    STATIC_OR_REGRESSED
  }

  public record HeartbeatCheckResult(
      HeartbeatCheckStatus status, long previous, long current) {}

  private final ConcurrentHashMap<String, Long> stationHeartbeats = new ConcurrentHashMap<>();

  /**
   * Atomically verifies that a PLC heartbeat tag counter strictly incremented since the last
   * observed station-wide sample. First positive sample records a baseline and returns
   * {@link HeartbeatCheckStatus#BASELINE_PENDING} so a frozen PLC's initial value is never accepted
   * without observing a real increment.
   */
  public HeartbeatCheckResult verifyAndAdvanceHeartbeat(
      String stationKey, String tagKey, long current) {
    if (current <= 0L) {
      return new HeartbeatCheckResult(HeartbeatCheckStatus.NON_POSITIVE, 0L, current);
    }
    String key =
        (stationKey != null ? stationKey.trim() : "")
            + "::"
            + (tagKey != null ? tagKey.trim() : "");
    HeartbeatCheckResult[] outcome = new HeartbeatCheckResult[1];
    stationHeartbeats.compute(
        key,
        (k, prev) -> {
          if (prev == null) {
            outcome[0] = new HeartbeatCheckResult(HeartbeatCheckStatus.BASELINE_PENDING, 0L, current);
            return current;
          }
          if (current <= prev) {
            outcome[0] =
                new HeartbeatCheckResult(HeartbeatCheckStatus.STATIC_OR_REGRESSED, prev, current);
            return prev;
          }
          outcome[0] = new HeartbeatCheckResult(HeartbeatCheckStatus.INCREMENTED, prev, current);
          return current;
        });
    return outcome[0];
  }

  public record StationForceUnlockAudit(
      String stationKey,
      String actorId,
      String reason,
      long revokedGeneration,
      long nextGeneration,
      long timestampMs) {}

  public enum MutationOutcome {
    OK,
    LOCK_LOST,
    STALE_FENCE,
    REVISION_CONFLICT,
    MISSING_CHECKPOINT,
    ALREADY_ADMITTED
  }

  private record LockRow(
      String ownerId,
      String fenceToken,
      String scopeKey,
      String attemptId,
      String checkpointRevision,
      long expiresAtMs) {}

  private final Path dbPath;
  private final Clock clock;
  private final Object dbMonitor = new Object();
  private final ConcurrentHashMap<String, ReentrantLock> stationMutexes = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<String, ReentrantReadWriteLock> stationDispatchLocks =
      new ConcurrentHashMap<>();
  private Connection connection;

  /**
   * Returns the per-station read lock held across durable AIS admission and HTTP handoff so
   * {@link #forceUnlockStation} (which acquires the matching write lock) cannot complete while an
   * already-admitted request is still racing to hand off to AIS.
   */
  public ReentrantReadWriteLock.ReadLock stationDispatchReadLock(String stationKey) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    return stationDispatchLocks
        .computeIfAbsent(cleanStation, k -> new ReentrantReadWriteLock())
        .readLock();
  }

  public CheckpointStore(Path dbPath) {
    this(dbPath, Clock.systemUTC());
  }

  public CheckpointStore(Path dbPath, Clock clock) {
    this.dbPath = Objects.requireNonNull(dbPath, "dbPath is required");
    this.clock = Objects.requireNonNull(clock, "clock is required");
    initialize();
  }

  private void initialize() {
    synchronized (dbMonitor) {
      try {
        Path parent = dbPath.toAbsolutePath().getParent();
        if (parent != null) {
          Files.createDirectories(parent);
        }
        connection = DriverManager.getConnection("jdbc:sqlite:" + dbPath.toAbsolutePath());
        try (Statement stmt = connection.createStatement()) {
          stmt.execute("PRAGMA journal_mode = WAL");
          stmt.execute("PRAGMA synchronous = FULL");
          stmt.execute("PRAGMA busy_timeout = 5000");
          stmt.execute(
              """
              CREATE TABLE IF NOT EXISTS e1_checkpoints (
                station_key TEXT NOT NULL,
                storage_key TEXT NOT NULL COLLATE BINARY,
                value_json TEXT NOT NULL,
                revision TEXT NOT NULL DEFAULT '',
                updated_at_ms INTEGER NOT NULL,
                PRIMARY KEY (station_key, storage_key)
              )
              """);
          stmt.execute(
              """
              CREATE TABLE IF NOT EXISTS e1_locks (
                station_key TEXT NOT NULL,
                lock_name TEXT NOT NULL,
                owner_id TEXT NOT NULL,
                fence_token TEXT NOT NULL DEFAULT '',
                scope_key TEXT NOT NULL DEFAULT '',
                attempt_id TEXT NOT NULL DEFAULT '',
                checkpoint_revision TEXT NOT NULL DEFAULT '',
                expires_at_ms INTEGER NOT NULL,
                PRIMARY KEY (station_key, lock_name)
              )
              """);
          stmt.execute(
              """
              CREATE TABLE IF NOT EXISTS e1_dispatches (
                station_key TEXT NOT NULL,
                scope_key TEXT NOT NULL,
                attempt_id TEXT NOT NULL,
                revision TEXT NOT NULL,
                fence_token TEXT NOT NULL,
                operation_name TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL,
                admitted_at_ms INTEGER NOT NULL,
                updated_at_ms INTEGER NOT NULL,
                PRIMARY KEY (station_key, scope_key, attempt_id)
              )
              """);
          stmt.execute(
              """
              CREATE TABLE IF NOT EXISTS e1_plc_acks (
                station_key TEXT NOT NULL,
                scope_key TEXT NOT NULL,
                attempt_id TEXT NOT NULL,
                tag_key TEXT NOT NULL,
                tag_path TEXT NOT NULL,
                ack_seq_id TEXT NOT NULL,
                value_json TEXT NOT NULL DEFAULT 'null',
                status TEXT NOT NULL,
                created_at_ms INTEGER NOT NULL,
                updated_at_ms INTEGER NOT NULL,
                PRIMARY KEY (station_key, scope_key, attempt_id, tag_key)
              )
              """);
          try {
            stmt.execute(
                "ALTER TABLE e1_plc_acks ADD COLUMN value_json TEXT NOT NULL DEFAULT 'null'");
          } catch (SQLException ignored) {
            // Column already exists on upgraded stores.
          }
          stmt.execute(
              """
              CREATE TABLE IF NOT EXISTS e1_station_fences (
                station_key TEXT NOT NULL PRIMARY KEY,
                generation INTEGER NOT NULL,
                active_session_id TEXT NOT NULL,
                updated_at_ms INTEGER NOT NULL
              )
              """);
          stmt.execute(
              """
              CREATE TABLE IF NOT EXISTS e1_station_fence_audit (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                station_key TEXT NOT NULL,
                actor_id TEXT NOT NULL,
                reason TEXT NOT NULL,
                revoked_generation INTEGER NOT NULL,
                next_generation INTEGER NOT NULL,
                timestamp_ms INTEGER NOT NULL
              )
              """);
          ensureColumn(stmt, "e1_checkpoints", "revision", "TEXT NOT NULL DEFAULT ''");
          ensureColumn(stmt, "e1_locks", "fence_token", "TEXT NOT NULL DEFAULT ''");
          ensureColumn(stmt, "e1_locks", "scope_key", "TEXT NOT NULL DEFAULT ''");
          ensureColumn(stmt, "e1_locks", "attempt_id", "TEXT NOT NULL DEFAULT ''");
          ensureColumn(stmt, "e1_locks", "checkpoint_revision", "TEXT NOT NULL DEFAULT ''");
        }
      } catch (Exception ex) {
        throw new IllegalStateException(
            "Failed to initialize Ignition Gateway SQLite checkpoint store at " + dbPath, ex);
      }
    }
  }

  private static void ensureColumn(
      Statement stmt, String tableName, String columnName, String columnDef) throws SQLException {
    boolean found = false;
    try (ResultSet rs = stmt.executeQuery("PRAGMA table_info(" + tableName + ")")) {
      while (rs.next()) {
        if (columnName.equalsIgnoreCase(rs.getString("name"))) {
          found = true;
          break;
        }
      }
    }
    if (!found) {
      stmt.execute("ALTER TABLE " + tableName + " ADD COLUMN " + columnName + " " + columnDef);
    }
  }

  public boolean isReady() {
    synchronized (dbMonitor) {
      if (connection == null) {
        return false;
      }
      try (Statement stmt = connection.createStatement();
          ResultSet rs = stmt.executeQuery("PRAGMA journal_mode")) {
        return rs.next() && "wal".equalsIgnoreCase(rs.getString(1));
      } catch (SQLException ex) {
        return false;
      }
    }
  }

  public String readJournalMode() {
    synchronized (dbMonitor) {
      try (Statement stmt = connection.createStatement();
          ResultSet rs = stmt.executeQuery("PRAGMA journal_mode")) {
        return rs.next() ? rs.getString(1) : "";
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed to read SQLite journal_mode", ex);
      }
    }
  }

  public int readSynchronousMode() {
    synchronized (dbMonitor) {
      try (Statement stmt = connection.createStatement();
          ResultSet rs = stmt.executeQuery("PRAGMA synchronous")) {
        return rs.next() ? rs.getInt(1) : -1;
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed to read SQLite synchronous pragma", ex);
      }
    }
  }

  public Optional<String> getCheckpoint(String stationKey, String storageKey) {
    return getCheckpointEntry(stationKey, storageKey).map(CheckpointEntry::valueJson);
  }

  public Optional<CheckpointEntry> getCheckpointEntry(String stationKey, String storageKey) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanKey = sanitizeKey(storageKey, "storageKey");
    synchronized (dbMonitor) {
      try (PreparedStatement ps =
          connection.prepareStatement(
              """
              SELECT storage_key, value_json, revision, updated_at_ms
              FROM e1_checkpoints
              WHERE station_key = ? AND storage_key = ?
              """)) {
        ps.setString(1, cleanStation);
        ps.setString(2, cleanKey);
        try (ResultSet rs = ps.executeQuery()) {
          if (!rs.next()) {
            return Optional.empty();
          }
          String valueJson = rs.getString(2);
          String revision = rs.getString(3);
          if (revision == null || revision.isEmpty()) {
            revision = extractRevisionFromJson(valueJson);
          }
          return Optional.of(
              new CheckpointEntry(rs.getString(1), valueJson, revision, rs.getLong(4)));
        }
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed reading checkpoint " + cleanKey, ex);
      }
    }
  }

  /**
   * Lists persisted checkpoints for {@code stationKey} whose {@code storage_key} starts with {@code
   * prefix} (or all keys when {@code prefix} is empty), sorted deterministically by {@code
   * storage_key ASC}. Runs directly against SQLite without acquiring a Gateway lease.
   */
  public List<CheckpointEntry> listCheckpoints(String stationKey, String prefix) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanPrefix = prefix != null ? prefix : "";
    synchronized (dbMonitor) {
      String sql =
          cleanPrefix.isEmpty()
              ? """
                SELECT storage_key, value_json, revision, updated_at_ms
                FROM e1_checkpoints
                WHERE station_key = ?
                ORDER BY storage_key ASC
                """
              : """
                SELECT storage_key, value_json, revision, updated_at_ms
                FROM e1_checkpoints
                WHERE station_key = ? AND substr(storage_key, 1, length(?)) = ?
                ORDER BY storage_key ASC
                """;
      try (PreparedStatement ps = connection.prepareStatement(sql)) {
        ps.setString(1, cleanStation);
        if (!cleanPrefix.isEmpty()) {
          ps.setString(2, cleanPrefix);
          ps.setString(3, cleanPrefix);
        }
        List<CheckpointEntry> out = new ArrayList<>();
        try (ResultSet rs = ps.executeQuery()) {
          while (rs.next()) {
            String valueJson = rs.getString(2);
            String revision = rs.getString(3);
            if (revision == null || revision.isEmpty()) {
              revision = extractRevisionFromJson(valueJson);
            }
            out.add(new CheckpointEntry(rs.getString(1), valueJson, revision, rs.getLong(4)));
          }
        }
        return out;
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed listing checkpoints for " + cleanStation, ex);
      }
    }
  }

  /**
   * Atomically verifies an active operation-bound server lease fence and server-side revision CAS
   * inside a single {@code BEGIN IMMEDIATE} transaction (sampling clock expiry inside the
   * transaction), persisting {@code (valueJson, nextRevision)} iff both checks hold.
   */
  public MutationOutcome putCheckpointCasFenced(
      String stationKey,
      String storageKey,
      String valueJson,
      String expectedRevision,
      String nextRevision,
      String lockName,
      String ownerId,
      String fenceToken,
      String boundAttemptId) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanKey = sanitizeKey(storageKey, "storageKey");
    String cleanNextRev = sanitizeKey(nextRevision, "nextRevision");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    String cleanFence = sanitizeKey(fenceToken, "fenceToken");
    String cleanExpectedRev = expectedRevision != null ? expectedRevision.trim() : "";
    String cleanAttempt = boundAttemptId != null ? boundAttemptId.trim() : "";
    Objects.requireNonNull(valueJson, "valueJson is required");

    synchronized (dbMonitor) {
      return runImmediateTransaction(
          "fenced CAS checkpoint write " + cleanKey,
          () -> {
            long now = clock.millis();
            LockRow lock =
                readActiveLockUnlocked(cleanStation, cleanLock, cleanOwner, cleanFence, now);
            if (lock == null || !lockAllowsScopeAndAttempt(lock, cleanKey, cleanAttempt)) {
              return MutationOutcome.LOCK_LOST;
            }
            Optional<CheckpointEntry> existing =
                readCheckpointUnlocked(cleanStation, cleanKey);
            if (cleanExpectedRev.isEmpty()) {
              if (existing.isPresent()) {
                return MutationOutcome.REVISION_CONFLICT;
              }
            } else {
              if (existing.isEmpty() || !cleanExpectedRev.equals(existing.get().revision())) {
                return MutationOutcome.REVISION_CONFLICT;
              }
            }
            upsertCheckpointStatement(cleanStation, cleanKey, valueJson, cleanNextRev, now);
            bindLockOperationUnlocked(
                cleanStation,
                cleanLock,
                cleanOwner,
                cleanFence,
                lock,
                cleanKey,
                cleanAttempt,
                cleanNextRev);
            return MutationOutcome.OK;
          });
    }
  }

  /**
   * Atomically verifies an active operation-bound server lease fence and server-side revision CAS
   * inside a single {@code BEGIN IMMEDIATE} transaction, deleting the checkpoint iff both hold.
   */
  public MutationOutcome deleteCheckpointCasFenced(
      String stationKey,
      String storageKey,
      String expectedRevision,
      String lockName,
      String ownerId,
      String fenceToken) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanKey = sanitizeKey(storageKey, "storageKey");
    String cleanExpectedRev = sanitizeKey(expectedRevision, "expectedRevision");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    String cleanFence = sanitizeKey(fenceToken, "fenceToken");

    synchronized (dbMonitor) {
      return runImmediateTransaction(
          "fenced CAS checkpoint delete " + cleanKey,
          () -> {
            long now = clock.millis();
            LockRow lock =
                readActiveLockUnlocked(cleanStation, cleanLock, cleanOwner, cleanFence, now);
            if (lock == null || !lockAllowsScopeAndAttempt(lock, cleanKey, "")) {
              return MutationOutcome.LOCK_LOST;
            }
            Optional<CheckpointEntry> existing = readCheckpointUnlocked(cleanStation, cleanKey);
            if (existing.isEmpty() || !cleanExpectedRev.equals(existing.get().revision())) {
              return MutationOutcome.REVISION_CONFLICT;
            }
            deleteCheckpointStatement(cleanStation, cleanKey);
            return MutationOutcome.OK;
          });
    }
  }

  /**
   * Atomically admits a durable AIS dispatch inside a single {@code BEGIN IMMEDIATE} transaction:
   *
   * <ol>
   *   <li>Samples {@code clock.millis()} inside {@code BEGIN IMMEDIATE} and verifies the lease
   *       fence is active and bound to {@code (stationKey, scopeKey, attemptId, revision)}.
   *   <li>Verifies a persisted {@code pending} checkpoint exists at {@code (stationKey, scopeKey)}
   *       matching {@code attemptId} and {@code revision}.
   *   <li>Atomically records {@code (stationKey, scopeKey, attemptId)} in {@code e1_dispatches} so
   *       duplicate dispatches are rejected fail-closed and accepted in-flight work remains
   *       visible to reconciliation across response loss or lease expiry.
   * </ol>
   */
  public MutationOutcome admitDurableDispatch(
      String stationKey,
      String lockName,
      String ownerId,
      String fenceToken,
      String scopeKey,
      String attemptId,
      String revision,
      String operationName) {
    return admitDurableDispatch(
        stationKey,
        lockName,
        ownerId,
        fenceToken,
        scopeKey,
        attemptId,
        revision,
        operationName,
        "",
        0L);
  }

  public MutationOutcome admitDurableDispatch(
      String stationKey,
      String lockName,
      String ownerId,
      String fenceToken,
      String scopeKey,
      String attemptId,
      String revision,
      String operationName,
      String callerSessionId,
      long expectedStationGeneration) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    String cleanFence = sanitizeKey(fenceToken, "fenceToken");
    String cleanScope = sanitizeKey(scopeKey, "scopeKey");
    String cleanAttempt = sanitizeKey(attemptId, "attemptId");
    String cleanRevision = sanitizeKey(revision, "revision");
    String cleanOp = operationName != null ? operationName.trim() : "";
    String cleanCallerSession = callerSessionId != null ? callerSessionId.trim() : "";
    boolean checkStationFence = !cleanCallerSession.isEmpty() || expectedStationGeneration > 0L;

    ReentrantLock fenceMutex =
        checkStationFence
            ? stationMutexes.computeIfAbsent(cleanStation + "::fence", k -> new ReentrantLock())
            : null;
    if (fenceMutex != null) {
      fenceMutex.lock();
    }
    try {
      synchronized (dbMonitor) {
        return runImmediateTransaction(
            "admit durable dispatch " + cleanScope,
            () -> {
              long now = clock.millis();
              if (checkStationFence) {
                if (cleanCallerSession.isEmpty() || expectedStationGeneration <= 0L) {
                  return MutationOutcome.STALE_FENCE;
                }
                StationFenceRecord activeFence = readStationFenceUnlocked(cleanStation);
                if (activeFence == null
                    || activeFence.activeSessionId().isEmpty()
                    || !activeFence.activeSessionId().equals(cleanCallerSession)
                    || activeFence.generation() != expectedStationGeneration
                    || isStationFenceExpired(activeFence, now)) {
                  return MutationOutcome.STALE_FENCE;
                }
                touchStationFenceUnlocked(cleanStation, now);
              }
              LockRow lock =
                  readActiveLockUnlocked(cleanStation, cleanLock, cleanOwner, cleanFence, now);
              if (lock == null
                  || !lockAllowsOperation(lock, cleanScope, cleanAttempt, cleanRevision)) {
                return MutationOutcome.LOCK_LOST;
              }
              Optional<CheckpointEntry> existing = readCheckpointUnlocked(cleanStation, cleanScope);
              if (existing.isEmpty()) {
                return MutationOutcome.MISSING_CHECKPOINT;
              }
              CheckpointEntry entry = existing.get();
              if (!cleanRevision.equals(entry.revision())
                  || !checkpointMatchesPendingAttempt(entry.valueJson(), cleanAttempt)) {
                return MutationOutcome.REVISION_CONFLICT;
              }
              if (hasDispatchRecordUnlocked(cleanStation, cleanScope, cleanAttempt)) {
                return MutationOutcome.ALREADY_ADMITTED;
              }
              insertDispatchUnlocked(
                  cleanStation,
                  cleanScope,
                  cleanAttempt,
                  cleanRevision,
                  cleanFence,
                  cleanOp,
                  "admitted",
                  now);
              bindLockOperationUnlocked(
                  cleanStation,
                  cleanLock,
                  cleanOwner,
                  cleanFence,
                  lock,
                  cleanScope,
                  cleanAttempt,
                  cleanRevision);
              return MutationOutcome.OK;
            });
      }
    } finally {
      if (fenceMutex != null) {
        fenceMutex.unlock();
      }
    }
  }

  /** Updates the durable dispatch admission status after contacting AIS. */
  public void recordDispatchOutcome(
      String stationKey, String scopeKey, String attemptId, String revision, String status) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanScope = sanitizeKey(scopeKey, "scopeKey");
    String cleanAttempt = sanitizeKey(attemptId, "attemptId");
    String cleanRevision = sanitizeKey(revision, "revision");
    String cleanStatus = sanitizeKey(status, "status");

    synchronized (dbMonitor) {
      runImmediateTransaction(
          "record dispatch outcome " + cleanScope,
          () -> {
            long now = clock.millis();
            try (PreparedStatement ps =
                connection.prepareStatement(
                    """
                    UPDATE e1_dispatches
                    SET status = ?, updated_at_ms = ?
                    WHERE station_key = ?
                      AND scope_key = ?
                      AND attempt_id = ?
                      AND revision = ?
                    """)) {
              ps.setString(1, cleanStatus);
              ps.setLong(2, now);
              ps.setString(3, cleanStation);
              ps.setString(4, cleanScope);
              ps.setString(5, cleanAttempt);
              ps.setString(6, cleanRevision);
              ps.executeUpdate();
              return true;
            }
          });
    }
  }

  public Optional<DispatchRecord> getDispatch(
      String stationKey, String scopeKey, String attemptId) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanScope = sanitizeKey(scopeKey, "scopeKey");
    String cleanAttempt = sanitizeKey(attemptId, "attemptId");
    synchronized (dbMonitor) {
      try (PreparedStatement ps =
          connection.prepareStatement(
              """
              SELECT scope_key, attempt_id, revision, fence_token, operation_name, status, admitted_at_ms, updated_at_ms
              FROM e1_dispatches
              WHERE station_key = ? AND scope_key = ? AND attempt_id = ?
              """)) {
        ps.setString(1, cleanStation);
        ps.setString(2, cleanScope);
        ps.setString(3, cleanAttempt);
        try (ResultSet rs = ps.executeQuery()) {
          return rs.next() ? Optional.of(readDispatchRow(rs)) : Optional.empty();
        }
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed reading dispatch record " + cleanScope, ex);
      }
    }
  }

  public Optional<DispatchRecord> getLatestDispatchForScope(String stationKey, String scopeKey) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanScope = sanitizeKey(scopeKey, "scopeKey");
    synchronized (dbMonitor) {
      try (PreparedStatement ps =
          connection.prepareStatement(
              """
              SELECT scope_key, attempt_id, revision, fence_token, operation_name, status, admitted_at_ms, updated_at_ms
              FROM e1_dispatches
              WHERE station_key = ? AND scope_key = ?
              ORDER BY admitted_at_ms DESC
              LIMIT 1
              """)) {
        ps.setString(1, cleanStation);
        ps.setString(2, cleanScope);
        try (ResultSet rs = ps.executeQuery()) {
          return rs.next() ? Optional.of(readDispatchRow(rs)) : Optional.empty();
        }
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed reading latest dispatch for " + cleanScope, ex);
      }
    }
  }

  public List<DispatchRecord> listDispatches(String stationKey, String scopePrefix) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanPrefix = scopePrefix != null ? scopePrefix : "";
    synchronized (dbMonitor) {
      String sql =
          cleanPrefix.isEmpty()
              ? """
                SELECT scope_key, attempt_id, revision, fence_token, operation_name, status, admitted_at_ms, updated_at_ms
                FROM e1_dispatches
                WHERE station_key = ?
                ORDER BY scope_key ASC, admitted_at_ms ASC
                """
              : """
                SELECT scope_key, attempt_id, revision, fence_token, operation_name, status, admitted_at_ms, updated_at_ms
                FROM e1_dispatches
                WHERE station_key = ? AND substr(scope_key, 1, length(?)) = ?
                ORDER BY scope_key ASC, admitted_at_ms ASC
                """;
      try (PreparedStatement ps = connection.prepareStatement(sql)) {
        ps.setString(1, cleanStation);
        if (!cleanPrefix.isEmpty()) {
          ps.setString(2, cleanPrefix);
          ps.setString(3, cleanPrefix);
        }
        List<DispatchRecord> out = new ArrayList<>();
        try (ResultSet rs = ps.executeQuery()) {
          while (rs.next()) {
            out.add(readDispatchRow(rs));
          }
        }
        return out;
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed listing dispatches for " + cleanStation, ex);
      }
    }
  }

  public boolean acquireLock(String stationKey, String lockName, String ownerId) {
    return acquireLockLease(stationKey, lockName, ownerId, DEFAULT_LOCK_TTL_MS).isPresent();
  }

  public boolean acquireLock(String stationKey, String lockName, String ownerId, long ttlMs) {
    return acquireLockLease(stationKey, lockName, ownerId, ttlMs).isPresent();
  }

  public Optional<LockLease> acquireLockLease(String stationKey, String lockName, String ownerId) {
    return acquireLockLease(stationKey, lockName, ownerId, DEFAULT_LOCK_TTL_MS, "", "", "");
  }

  public Optional<LockLease> acquireLockLease(
      String stationKey, String lockName, String ownerId, long ttlMs) {
    return acquireLockLease(stationKey, lockName, ownerId, ttlMs, "", "", "");
  }

  /**
   * Atomically acquires an exclusive lease for {@code (stationKey, lockName)} under {@code BEGIN
   * IMMEDIATE} (sampling clock expiry inside the transaction) using a single conditional SQL
   * upsert that only succeeds when no unexpired lease exists, minting a fresh server-side fencing
   * token optionally bound to {@code (scopeKey, attemptId, checkpointRevision)}.
   */
  public Optional<LockLease> acquireLockLease(
      String stationKey,
      String lockName,
      String ownerId,
      long ttlMs,
      String scopeKey,
      String attemptId,
      String checkpointRevision) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    String cleanScope = scopeKey != null ? scopeKey.trim() : "";
    String cleanAttempt = attemptId != null ? attemptId.trim() : "";
    String cleanRev = checkpointRevision != null ? checkpointRevision.trim() : "";
    long boundedTtl = Math.max(1_000L, ttlMs);

    ReentrantLock mutex =
        stationMutexes.computeIfAbsent(cleanStation + "::" + cleanLock, k -> new ReentrantLock());
    mutex.lock();
    try {
      String fenceToken = "ft-" + UUID.randomUUID();
      synchronized (dbMonitor) {
        return runImmediateTransaction(
            "acquire lock " + cleanLock,
            () -> {
              long now = clock.millis();
              long expiresAt = now + boundedTtl;
              try (PreparedStatement upsert =
                  connection.prepareStatement(
                      """
                      INSERT INTO e1_locks (
                        station_key,
                        lock_name,
                        owner_id,
                        fence_token,
                        scope_key,
                        attempt_id,
                        checkpoint_revision,
                        expires_at_ms
                      )
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                      ON CONFLICT(station_key, lock_name)
                      DO UPDATE SET
                        owner_id = excluded.owner_id,
                        fence_token = excluded.fence_token,
                        scope_key = excluded.scope_key,
                        attempt_id = excluded.attempt_id,
                        checkpoint_revision = excluded.checkpoint_revision,
                        expires_at_ms = excluded.expires_at_ms
                      WHERE e1_locks.expires_at_ms <= ?
                      """)) {
                upsert.setString(1, cleanStation);
                upsert.setString(2, cleanLock);
                upsert.setString(3, cleanOwner);
                upsert.setString(4, fenceToken);
                upsert.setString(5, cleanScope);
                upsert.setString(6, cleanAttempt);
                upsert.setString(7, cleanRev);
                upsert.setLong(8, expiresAt);
                upsert.setLong(9, now);
                if (upsert.executeUpdate() != 1) {
                  return Optional.empty();
                }
                return Optional.of(
                    new LockLease(
                        cleanOwner, fenceToken, expiresAt, cleanScope, cleanAttempt, cleanRev));
              }
            });
      }
    } finally {
      mutex.unlock();
    }
  }

  public boolean renewLock(String stationKey, String lockName, String ownerId, String fenceToken) {
    return renewLock(stationKey, lockName, ownerId, fenceToken, DEFAULT_LOCK_TTL_MS);
  }

  /**
   * Renews an active lease for {@code (stationKey, lockName)} ONLY when the lease has not expired
   * (sampling {@code clock.millis()} inside {@code BEGIN IMMEDIATE}) and matches both {@code
   * ownerId} and {@code fenceToken}.
   */
  public boolean renewLock(
      String stationKey, String lockName, String ownerId, String fenceToken, long ttlMs) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    String cleanFence = sanitizeKey(fenceToken, "fenceToken");
    long boundedTtl = Math.max(1_000L, ttlMs);

    ReentrantLock mutex =
        stationMutexes.computeIfAbsent(cleanStation + "::" + cleanLock, k -> new ReentrantLock());
    mutex.lock();
    try {
      synchronized (dbMonitor) {
        return runImmediateTransaction(
            "renew lock " + cleanLock,
            () -> {
              long now = clock.millis();
              long nextExpiry = now + boundedTtl;
              try (PreparedStatement ps =
                  connection.prepareStatement(
                      """
                      UPDATE e1_locks
                      SET expires_at_ms = ?
                      WHERE station_key = ?
                        AND lock_name = ?
                        AND owner_id = ?
                        AND fence_token = ?
                        AND expires_at_ms > ?
                      """)) {
                ps.setLong(1, nextExpiry);
                ps.setString(2, cleanStation);
                ps.setString(3, cleanLock);
                ps.setString(4, cleanOwner);
                ps.setString(5, cleanFence);
                ps.setLong(6, now);
                return ps.executeUpdate() > 0;
              }
            });
      }
    } finally {
      mutex.unlock();
    }
  }

  /**
   * Returns {@code true} iff {@code (stationKey, lockName)} is actively leased by {@code ownerId}
   * with matching server-minted {@code fenceToken}.
   */
  public boolean isLockHeldByFence(
      String stationKey, String lockName, String ownerId, String fenceToken) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    String cleanFence = sanitizeKey(fenceToken, "fenceToken");
    synchronized (dbMonitor) {
      try {
        long now = clock.millis();
        return readActiveLockUnlocked(cleanStation, cleanLock, cleanOwner, cleanFence, now) != null;
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed checking lock " + cleanLock, ex);
      }
    }
  }

  /**
   * Returns {@code true} iff no OTHER owner holds an unexpired lock on {@code stationKey}
   * (enforcing station-global mutual exclusion across tag writes and JDE mutations).
   */
  public boolean isStationLockedByOther(String stationKey, String allowedOwnerPrefix) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanPrefix = allowedOwnerPrefix != null ? allowedOwnerPrefix.trim() : "";
    synchronized (dbMonitor) {
      long now = clock.millis();
      try (PreparedStatement ps =
          connection.prepareStatement(
              """
              SELECT owner_id FROM e1_locks
              WHERE station_key = ? AND expires_at_ms > ?
              """)) {
        ps.setString(1, cleanStation);
        ps.setLong(2, now);
        try (ResultSet rs = ps.executeQuery()) {
          while (rs.next()) {
            String owner = rs.getString(1);
            if (cleanPrefix.isEmpty() || !owner.startsWith(cleanPrefix)) {
              return true;
            }
          }
          return false;
        }
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed checking station-global lock for " + cleanStation, ex);
      }
    }
  }

  /**
   * Persists a durable {@code PENDING_PLC_ACK} outbox row after a JDE commit so PLC handshake
   * {@code Ack_SeqId} writes can be replayed idempotently across HMI disconnects or restarts.
   */
  public PlcAckOutboxRecord recordPendingPlcAck(
      String stationKey,
      String scopeKey,
      String attemptId,
      String tagKey,
      String tagPath,
      String ackSeqId) {
    return recordPendingPlcAck(stationKey, scopeKey, attemptId, tagKey, tagPath, ackSeqId, "null");
  }

  public PlcAckOutboxRecord recordPendingPlcAck(
      String stationKey,
      String scopeKey,
      String attemptId,
      String tagKey,
      String tagPath,
      String ackSeqId,
      String valueJson) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanScope = sanitizeKey(scopeKey, "scopeKey");
    String cleanAttempt = sanitizeKey(attemptId, "attemptId");
    String cleanTagKey = sanitizeKey(tagKey, "tagKey");
    String cleanTagPath = sanitizeKey(tagPath, "tagPath");
    String cleanSeq = sanitizeKey(ackSeqId, "ackSeqId");
    String cleanValueJson = valueJson != null && !valueJson.isBlank() ? valueJson : "null";
    synchronized (dbMonitor) {
      return runImmediateTransaction(
          "record pending PLC ack " + cleanTagKey,
          () -> {
            long now = clock.millis();
            try (PreparedStatement ps =
                connection.prepareStatement(
                    """
                    INSERT INTO e1_plc_acks (
                      station_key, scope_key, attempt_id, tag_key, tag_path, ack_seq_id, value_json, status, created_at_ms, updated_at_ms
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_PLC_ACK', ?, ?)
                    ON CONFLICT(station_key, scope_key, attempt_id, tag_key)
                    DO UPDATE SET
                      tag_path = excluded.tag_path,
                      ack_seq_id = excluded.ack_seq_id,
                      value_json = excluded.value_json,
                      updated_at_ms = excluded.updated_at_ms
                    """)) {
              ps.setString(1, cleanStation);
              ps.setString(2, cleanScope);
              ps.setString(3, cleanAttempt);
              ps.setString(4, cleanTagKey);
              ps.setString(5, cleanTagPath);
              ps.setString(6, cleanSeq);
              ps.setString(7, cleanValueJson);
              ps.setLong(8, now);
              ps.setLong(9, now);
              ps.executeUpdate();
            }
            return new PlcAckOutboxRecord(
                cleanStation,
                cleanScope,
                cleanAttempt,
                cleanTagKey,
                cleanTagPath,
                cleanSeq,
                "PENDING_PLC_ACK",
                now,
                now,
                cleanValueJson);
          });
    }
  }

  /** Transitions a {@code PENDING_PLC_ACK} row to {@code ACK_CONFIRMED} or {@code ACK_FAILED}. */
  public boolean settlePlcAck(
      String stationKey, String scopeKey, String attemptId, String tagKey, String status) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanScope = sanitizeKey(scopeKey, "scopeKey");
    String cleanAttempt = sanitizeKey(attemptId, "attemptId");
    String cleanTagKey = sanitizeKey(tagKey, "tagKey");
    String cleanStatus = sanitizeKey(status, "status");
    synchronized (dbMonitor) {
      return runImmediateTransaction(
          "settle PLC ack " + cleanTagKey,
          () -> {
            long now = clock.millis();
            try (PreparedStatement ps =
                connection.prepareStatement(
                    """
                    UPDATE e1_plc_acks
                    SET status = ?, updated_at_ms = ?
                    WHERE station_key = ? AND scope_key = ? AND attempt_id = ? AND tag_key = ?
                    """)) {
              ps.setString(1, cleanStatus);
              ps.setLong(2, now);
              ps.setString(3, cleanStation);
              ps.setString(4, cleanScope);
              ps.setString(5, cleanAttempt);
              ps.setString(6, cleanTagKey);
              return ps.executeUpdate() > 0;
            }
          });
    }
  }

  /** Lists unconfirmed {@code PENDING_PLC_ACK} entries for {@code stationKey} in FIFO order. */
  public List<PlcAckOutboxRecord> listPendingPlcAcks(String stationKey) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    synchronized (dbMonitor) {
      try (PreparedStatement ps =
          connection.prepareStatement(
              """
              SELECT station_key, scope_key, attempt_id, tag_key, tag_path, ack_seq_id, status, created_at_ms, updated_at_ms, value_json
              FROM e1_plc_acks
              WHERE station_key = ? AND status = 'PENDING_PLC_ACK'
              ORDER BY created_at_ms ASC
              """)) {
        ps.setString(1, cleanStation);
        List<PlcAckOutboxRecord> out = new ArrayList<>();
        try (ResultSet rs = ps.executeQuery()) {
          while (rs.next()) {
            out.add(
                new PlcAckOutboxRecord(
                    rs.getString(1),
                    rs.getString(2),
                    rs.getString(3),
                    rs.getString(4),
                    rs.getString(5),
                    rs.getString(6),
                    rs.getString(7),
                    rs.getLong(8),
                    rs.getLong(9),
                    rs.getString(10)));
          }
        }
        return out;
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed listing pending PLC acks for " + cleanStation, ex);
      }
    }
  }

  public void releaseLock(String stationKey, String lockName, String ownerId, String fenceToken) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    String cleanFence = sanitizeKey(fenceToken, "fenceToken");
    synchronized (dbMonitor) {
      runImmediateTransaction(
          "release lock " + cleanLock,
          () -> {
            try (PreparedStatement ps =
                connection.prepareStatement(
                    """
                    DELETE FROM e1_locks
                    WHERE station_key = ? AND lock_name = ? AND owner_id = ? AND fence_token = ?
                    """)) {
              ps.setString(1, cleanStation);
              ps.setString(2, cleanLock);
              ps.setString(3, cleanOwner);
              ps.setString(4, cleanFence);
              ps.executeUpdate();
              return true;
            }
          });
    }
  }

  public void releaseLock(String stationKey, String lockName, String ownerId) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    synchronized (dbMonitor) {
      runImmediateTransaction(
          "release lock " + cleanLock,
          () -> {
            try (PreparedStatement ps =
                connection.prepareStatement(
                    "DELETE FROM e1_locks WHERE station_key = ? AND lock_name = ? AND owner_id = ?")) {
              ps.setString(1, cleanStation);
              ps.setString(2, cleanLock);
              ps.setString(3, cleanOwner);
              ps.executeUpdate();
              return true;
            }
          });
    }
  }

  @Override
  public void close() {
    synchronized (dbMonitor) {
      if (connection != null) {
        try {
          connection.close();
        } catch (SQLException ignored) {
          // Safe shutdown.
        } finally {
          connection = null;
        }
      }
    }
  }

  private Optional<CheckpointEntry> readCheckpointUnlocked(String cleanStation, String cleanKey)
      throws SQLException {
    try (PreparedStatement ps =
        connection.prepareStatement(
            """
            SELECT storage_key, value_json, revision, updated_at_ms
            FROM e1_checkpoints
            WHERE station_key = ? AND storage_key = ?
            """)) {
      ps.setString(1, cleanStation);
      ps.setString(2, cleanKey);
      try (ResultSet rs = ps.executeQuery()) {
        if (!rs.next()) {
          return Optional.empty();
        }
        String valueJson = rs.getString(2);
        String revision = rs.getString(3);
        if (revision == null || revision.isEmpty()) {
          revision = extractRevisionFromJson(valueJson);
        }
        return Optional.of(
            new CheckpointEntry(rs.getString(1), valueJson, revision, rs.getLong(4)));
      }
    }
  }

  private void upsertCheckpointStatement(
      String cleanStation, String cleanKey, String valueJson, String revision, long now)
      throws SQLException {
    try (PreparedStatement ps =
        connection.prepareStatement(
            """
            INSERT INTO e1_checkpoints (station_key, storage_key, value_json, revision, updated_at_ms)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(station_key, storage_key)
            DO UPDATE SET
              value_json = excluded.value_json,
              revision = excluded.revision,
              updated_at_ms = excluded.updated_at_ms
            """)) {
      ps.setString(1, cleanStation);
      ps.setString(2, cleanKey);
      ps.setString(3, valueJson);
      ps.setString(4, revision);
      ps.setLong(5, now);
      ps.executeUpdate();
    }
  }

  private void deleteCheckpointStatement(String cleanStation, String cleanKey) throws SQLException {
    try (PreparedStatement ps =
        connection.prepareStatement(
            "DELETE FROM e1_checkpoints WHERE station_key = ? AND storage_key = ?")) {
      ps.setString(1, cleanStation);
      ps.setString(2, cleanKey);
      ps.executeUpdate();
    }
  }

  private LockRow readActiveLockUnlocked(
      String cleanStation, String cleanLock, String cleanOwner, String cleanFence, long now)
      throws SQLException {
    try (PreparedStatement ps =
        connection.prepareStatement(
            """
            SELECT owner_id, fence_token, scope_key, attempt_id, checkpoint_revision, expires_at_ms
            FROM e1_locks
            WHERE station_key = ?
              AND lock_name = ?
              AND owner_id = ?
              AND fence_token = ?
              AND expires_at_ms > ?
            """)) {
      ps.setString(1, cleanStation);
      ps.setString(2, cleanLock);
      ps.setString(3, cleanOwner);
      ps.setString(4, cleanFence);
      ps.setLong(5, now);
      try (ResultSet rs = ps.executeQuery()) {
        if (!rs.next()) {
          return null;
        }
        return new LockRow(
            rs.getString(1),
            rs.getString(2),
            rs.getString(3) != null ? rs.getString(3) : "",
            rs.getString(4) != null ? rs.getString(4) : "",
            rs.getString(5) != null ? rs.getString(5) : "",
            rs.getLong(6));
      }
    }
  }

  private static boolean lockAllowsScopeAndAttempt(
      LockRow lock, String scopeKey, String attemptId) {
    if (!lock.scopeKey().isEmpty() && !lock.scopeKey().equals(scopeKey)) {
      return false;
    }
    if (!lock.attemptId().isEmpty()
        && !attemptId.isEmpty()
        && !lock.attemptId().equals(attemptId)) {
      return false;
    }
    return true;
  }

  private static boolean lockAllowsOperation(
      LockRow lock, String scopeKey, String attemptId, String revision) {
    if (!lockAllowsScopeAndAttempt(lock, scopeKey, attemptId)) {
      return false;
    }
    if (!lock.checkpointRevision().isEmpty() && !lock.checkpointRevision().equals(revision)) {
      return false;
    }
    return true;
  }

  private void bindLockOperationUnlocked(
      String cleanStation,
      String cleanLock,
      String cleanOwner,
      String cleanFence,
      LockRow current,
      String scopeKey,
      String attemptId,
      String revision)
      throws SQLException {
    String nextScope = current.scopeKey().isEmpty() ? scopeKey : current.scopeKey();
    String nextAttempt = current.attemptId().isEmpty() ? attemptId : current.attemptId();
    String nextRev = current.checkpointRevision().isEmpty() ? revision : current.checkpointRevision();
    if (nextScope.equals(current.scopeKey())
        && nextAttempt.equals(current.attemptId())
        && nextRev.equals(current.checkpointRevision())) {
      return;
    }
    try (PreparedStatement ps =
        connection.prepareStatement(
            """
            UPDATE e1_locks
            SET scope_key = ?, attempt_id = ?, checkpoint_revision = ?
            WHERE station_key = ?
              AND lock_name = ?
              AND owner_id = ?
              AND fence_token = ?
            """)) {
      ps.setString(1, nextScope);
      ps.setString(2, nextAttempt);
      ps.setString(3, nextRev);
      ps.setString(4, cleanStation);
      ps.setString(5, cleanLock);
      ps.setString(6, cleanOwner);
      ps.setString(7, cleanFence);
      ps.executeUpdate();
    }
  }

  private boolean hasDispatchRecordUnlocked(
      String cleanStation, String cleanScope, String cleanAttempt) throws SQLException {
    try (PreparedStatement ps =
        connection.prepareStatement(
            """
            SELECT 1 FROM e1_dispatches
            WHERE station_key = ? AND scope_key = ? AND attempt_id = ?
            """)) {
      ps.setString(1, cleanStation);
      ps.setString(2, cleanScope);
      ps.setString(3, cleanAttempt);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next();
      }
    }
  }

  private void insertDispatchUnlocked(
      String cleanStation,
      String cleanScope,
      String cleanAttempt,
      String cleanRevision,
      String cleanFence,
      String cleanOp,
      String status,
      long now)
      throws SQLException {
    try (PreparedStatement ps =
        connection.prepareStatement(
            """
            INSERT INTO e1_dispatches (
              station_key,
              scope_key,
              attempt_id,
              revision,
              fence_token,
              operation_name,
              status,
              admitted_at_ms,
              updated_at_ms
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """)) {
      ps.setString(1, cleanStation);
      ps.setString(2, cleanScope);
      ps.setString(3, cleanAttempt);
      ps.setString(4, cleanRevision);
      ps.setString(5, cleanFence);
      ps.setString(6, cleanOp);
      ps.setString(7, status);
      ps.setLong(8, now);
      ps.setLong(9, now);
      ps.executeUpdate();
    }
  }

  private static DispatchRecord readDispatchRow(ResultSet rs) throws SQLException {
    return new DispatchRecord(
        rs.getString(1),
        rs.getString(2),
        rs.getString(3),
        rs.getString(4),
        rs.getString(5),
        rs.getString(6),
        rs.getLong(7),
        rs.getLong(8));
  }

  private static String extractRevisionFromJson(String valueJson) {
    if (valueJson == null || valueJson.isBlank()) {
      return "";
    }
    try {
      JsonElement elem = JsonParser.parseString(valueJson);
      if (elem != null && elem.isJsonObject()) {
        JsonObject obj = elem.getAsJsonObject();
        if (obj.has("revision") && !obj.get("revision").isJsonNull()) {
          return obj.get("revision").getAsString().trim();
        }
      }
    } catch (Exception ignored) {
      // Fall back to empty revision for non-JSON / corrupt records.
    }
    return "";
  }

  private static boolean checkpointMatchesPendingAttempt(String valueJson, String attemptId) {
    if (valueJson == null || valueJson.isBlank()) {
      return false;
    }
    try {
      JsonElement elem = JsonParser.parseString(valueJson);
      if (elem == null || !elem.isJsonObject()) {
        return false;
      }
      JsonObject obj = elem.getAsJsonObject();
      String status =
          obj.has("status") && !obj.get("status").isJsonNull()
              ? obj.get("status").getAsString().trim()
              : "";
      String persistedAttempt =
          obj.has("attemptId") && !obj.get("attemptId").isJsonNull()
              ? obj.get("attemptId").getAsString().trim()
              : "";
      return "pending".equals(status) && attemptId.equals(persistedAttempt);
    } catch (Exception ignored) {
      return false;
    }
  }

  @FunctionalInterface
  private interface SqlWork<T> {
    T run() throws SQLException;
  }

  private <T> T runImmediateTransaction(String label, SqlWork<T> work) {
    try (Statement stmt = connection.createStatement()) {
      stmt.execute("BEGIN IMMEDIATE");
      boolean committed = false;
      try {
        T result = work.run();
        stmt.execute("COMMIT");
        committed = true;
        return result;
      } finally {
        if (!committed) {
          try {
            stmt.execute("ROLLBACK");
          } catch (SQLException ignored) {
            // Preserve primary failure.
          }
        }
      }
    } catch (SQLException ex) {
      throw new IllegalStateException("Failed SQLite transaction for " + label, ex);
    }
  }

  private static boolean isStationFenceExpired(StationFenceRecord record, long nowMs) {
    return record.updatedAtMs() > 0L
        && (nowMs - record.updatedAtMs()) >= DEFAULT_STATION_FENCE_TTL_MS;
  }

  private void touchStationFenceUnlocked(String cleanStation, long nowMs) throws SQLException {
    try (PreparedStatement ps =
        connection.prepareStatement(
            "UPDATE e1_station_fences SET updated_at_ms = ? WHERE station_key = ?")) {
      ps.setLong(1, nowMs);
      ps.setString(2, cleanStation);
      ps.executeUpdate();
    }
  }

  /**
   * Acquires the Gateway-authoritative station fence for {@code sessionId}. Refuses silent
   * takeover when another session actively holds the station — a supervisor must call
   * {@link #forceUnlockStation} first. Same-session re-acquisition is idempotent.
   */
  public StationFenceAcquireResult tryAcquireStationFence(String stationKey, String sessionId) {
    return tryAcquireStationFence(stationKey, sessionId, null);
  }

  /**
   * Acquires the Gateway-authoritative station fence for {@code sessionId}, re-verifying {@code
   * callerStillActive} inside the per-station lock + {@code dbMonitor} so an in-flight acquisition
   * cannot outlive last-delegate shutdown without ever holding a Gateway-wide lock across station
   * waits.
   */
  public StationFenceAcquireResult tryAcquireStationFence(
      String stationKey, String sessionId, java.util.function.BooleanSupplier callerStillActive) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanSession = sanitizeKey(sessionId, "sessionId");
    ReentrantReadWriteLock.WriteLock dispatchWriteLock =
        stationDispatchLocks
            .computeIfAbsent(cleanStation, k -> new ReentrantReadWriteLock())
            .writeLock();
    dispatchWriteLock.lock();
    try {
      ReentrantLock mutex =
          stationMutexes.computeIfAbsent(cleanStation + "::fence", k -> new ReentrantLock());
      mutex.lock();
      try {
        synchronized (dbMonitor) {
          if (callerStillActive != null && !callerStillActive.getAsBoolean()) {
            return new StationFenceAcquireResult(false, null, "__revoked__");
          }
          return runImmediateTransaction(
              "acquire station fence " + cleanStation,
              () -> {
                long now = clock.millis();
                StationFenceRecord existing = readStationFenceUnlocked(cleanStation);
                if (existing != null && !existing.activeSessionId().isEmpty()) {
                  boolean expired = isStationFenceExpired(existing, now);
                  if (existing.activeSessionId().equals(cleanSession) && !expired) {
                    touchStationFenceUnlocked(cleanStation, now);
                    return new StationFenceAcquireResult(
                        true,
                        new StationFenceRecord(
                            existing.stationKey(),
                            existing.activeSessionId(),
                            existing.generation(),
                            now),
                        "");
                  }
                  if (!expired) {
                    return new StationFenceAcquireResult(
                        false, existing, existing.activeSessionId());
                  }
                }
                long nextGen = (existing != null ? existing.generation() : 0L) + 1L;
                try (PreparedStatement ps =
                    connection.prepareStatement(
                        """
                        INSERT INTO e1_station_fences (station_key, generation, active_session_id, updated_at_ms)
                        VALUES (?, ?, ?, ?)
                        ON CONFLICT(station_key) DO UPDATE SET
                          generation = excluded.generation,
                          active_session_id = excluded.active_session_id,
                          updated_at_ms = excluded.updated_at_ms
                        """)) {
                  ps.setString(1, cleanStation);
                  ps.setLong(2, nextGen);
                  ps.setString(3, cleanSession);
                  ps.setLong(4, now);
                  ps.executeUpdate();
                }
                return new StationFenceAcquireResult(
                    true, new StationFenceRecord(cleanStation, cleanSession, nextGen, now), "");
              });
        }
      } finally {
        mutex.unlock();
      }
    } finally {
      dispatchWriteLock.unlock();
    }
  }

  private StationFenceRecord readStationFenceUnlocked(String cleanStation) throws SQLException {
    try (PreparedStatement ps =
        connection.prepareStatement(
            """
            SELECT station_key, active_session_id, generation, updated_at_ms
            FROM e1_station_fences
            WHERE station_key = ?
            """)) {
      ps.setString(1, cleanStation);
      try (ResultSet rs = ps.executeQuery()) {
        if (!rs.next()) {
          return null;
        }
        return new StationFenceRecord(
            rs.getString(1), rs.getString(2), rs.getLong(3), rs.getLong(4));
      }
    }
  }

  /**
   * Releases any station fences actively held by {@code sessionId} (e.g. on Perspective component
   * shutdown or orderly disconnect), advancing generation and revoking that session's operation
   * leases in the same transaction. A reconnected session can acquire without supervisor intervention.
   */
  public void releaseStationFenceForSession(String sessionId) {
    releaseStationFenceForSession(sessionId, null);
  }

  public void releaseStationFenceForSession(
      String sessionId, java.util.function.BooleanSupplier shouldStillRelease) {
    if (sessionId == null || sessionId.isBlank()) {
      return;
    }
    String cleanSession = sessionId.trim();
    String ownerPrefix = cleanSession + SESSION_OWNER_SEP;
    List<String> ownedStations = new ArrayList<>();
    synchronized (dbMonitor) {
      try (PreparedStatement ps =
          connection.prepareStatement(
              """
              SELECT station_key
              FROM e1_station_fences
              WHERE active_session_id = ?
              ORDER BY station_key ASC
              """)) {
        ps.setString(1, cleanSession);
        try (ResultSet rs = ps.executeQuery()) {
          while (rs.next()) {
            String stationKey = rs.getString(1);
            if (stationKey != null && !stationKey.isBlank()) {
              ownedStations.add(stationKey.trim());
            }
          }
        }
      } catch (SQLException ex) {
        throw new IllegalStateException(
            "Failed listing station fences for session " + cleanSession, ex);
      }
    }
    for (String cleanStation : ownedStations) {
      ReentrantReadWriteLock.WriteLock dispatchWriteLock =
          stationDispatchLocks
              .computeIfAbsent(cleanStation, k -> new ReentrantReadWriteLock())
              .writeLock();
      dispatchWriteLock.lock();
      try {
        ReentrantLock mutex =
            stationMutexes.computeIfAbsent(cleanStation + "::fence", k -> new ReentrantLock());
        mutex.lock();
        try {
          synchronized (dbMonitor) {
            if (shouldStillRelease != null && !shouldStillRelease.getAsBoolean()) {
              return;
            }
            runImmediateTransaction(
                "release station fence " + cleanStation + " for session " + cleanSession,
                () -> {
                  long now = clock.millis();
                  try (PreparedStatement ps =
                      connection.prepareStatement(
                          """
                          UPDATE e1_station_fences
                          SET active_session_id = '',
                              generation = generation + 1,
                              updated_at_ms = ?
                          WHERE station_key = ? AND active_session_id = ?
                          """)) {
                    ps.setLong(1, now);
                    ps.setString(2, cleanStation);
                    ps.setString(3, cleanSession);
                    if (ps.executeUpdate() == 1) {
                      try (PreparedStatement revoke =
                          connection.prepareStatement(
                              "DELETE FROM e1_locks WHERE station_key = ? AND instr(owner_id, ?) = 1")) {
                        revoke.setString(1, cleanStation);
                        revoke.setString(2, ownerPrefix);
                        revoke.executeUpdate();
                      }
                    }
                    return true;
                  }
                });
          }
        } finally {
          mutex.unlock();
        }
      } finally {
        dispatchWriteLock.unlock();
      }
    }
  }

  /**
   * Revokes the active station fence and deletes active operation locks for {@code stationKey},
   * advancing the monotonic generation and persisting an immutable force-unlock audit row.
   */
  public StationForceUnlockAudit forceUnlockStation(
      String stationKey, String actorId, String reason) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanActor = actorId != null && !actorId.isBlank() ? actorId.trim() : "unknown";
    String cleanReason =
        reason != null && !reason.isBlank() ? reason.trim() : "operator force-unlock";
    ReentrantReadWriteLock.WriteLock dispatchWriteLock =
        stationDispatchLocks
            .computeIfAbsent(cleanStation, k -> new ReentrantReadWriteLock())
            .writeLock();
    dispatchWriteLock.lock();
    try {
      ReentrantLock mutex =
          stationMutexes.computeIfAbsent(cleanStation + "::fence", k -> new ReentrantLock());
      mutex.lock();
      try {
        synchronized (dbMonitor) {
          return runImmediateTransaction(
              "force-unlock station " + cleanStation,
              () -> {
                long now = clock.millis();
                long revokedGen = readStationFenceGenerationUnlocked(cleanStation);
                long nextGen = revokedGen + 1L;
                try (PreparedStatement ps =
                    connection.prepareStatement(
                        """
                        INSERT INTO e1_station_fences (station_key, generation, active_session_id, updated_at_ms)
                        VALUES (?, ?, '', ?)
                        ON CONFLICT(station_key) DO UPDATE SET
                          generation = excluded.generation,
                          active_session_id = '',
                          updated_at_ms = excluded.updated_at_ms
                        """)) {
                  ps.setString(1, cleanStation);
                  ps.setLong(2, nextGen);
                  ps.setLong(3, now);
                  ps.executeUpdate();
                }
                try (PreparedStatement del =
                    connection.prepareStatement("DELETE FROM e1_locks WHERE station_key = ?")) {
                  del.setString(1, cleanStation);
                  del.executeUpdate();
                }
                try (PreparedStatement audit =
                    connection.prepareStatement(
                        """
                        INSERT INTO e1_station_fence_audit (
                          station_key, actor_id, reason, revoked_generation, next_generation, timestamp_ms
                        ) VALUES (?, ?, ?, ?, ?, ?)
                        """)) {
                  audit.setString(1, cleanStation);
                  audit.setString(2, cleanActor);
                  audit.setString(3, cleanReason);
                  audit.setLong(4, revokedGen);
                  audit.setLong(5, nextGen);
                  audit.setLong(6, now);
                  audit.executeUpdate();
                }
                return new StationForceUnlockAudit(
                    cleanStation, cleanActor, cleanReason, revokedGen, nextGen, now);
              });
        }
      } finally {
        mutex.unlock();
      }
    } finally {
      dispatchWriteLock.unlock();
    }
  }

  /**
   * Executes {@code onAdmitted} while holding the station fence mutex and {@code dbMonitor} after
   * verifying the persisted station fence matches {@code (sessionId, expectedGeneration)}. Prevents
   * concurrent {@link #forceUnlockStation} from interleaving between fence verification, ACK
   * recording, and handoff to Ignition's {@code writeAsync}.
   *
   * @return {@code null} when verified and {@code onAdmitted} ran, or a {@code STALE_FENCE_TOKEN}
   *     denial message.
   */
  public String executeUnderStationFence(
      String stationKey, String sessionId, long expectedGeneration, Runnable onAdmitted) {
    if (stationKey == null || stationKey.isBlank() || sessionId == null || sessionId.isBlank()) {
      return "STALE_FENCE_TOKEN: Station fence enforcement requires a non-empty stationKey and sessionId.";
    }
    if (expectedGeneration <= 0L) {
      return "STALE_FENCE_TOKEN: PLC tag write for station '"
          + stationKey.trim()
          + "' requires a positive Gateway stationFenceGeneration.";
    }
    String cleanStation = stationKey.trim();
    String cleanSession = sessionId.trim();
    ReentrantLock mutex =
        stationMutexes.computeIfAbsent(cleanStation + "::fence", k -> new ReentrantLock());
    mutex.lock();
    try {
      synchronized (dbMonitor) {
        StationFenceRecord activeFence;
        try {
          activeFence = readStationFenceUnlocked(cleanStation);
        } catch (SQLException ex) {
          throw new IllegalStateException("Failed verifying station fence for " + cleanStation, ex);
        }
        long now = clock.millis();
        if (activeFence == null
            || activeFence.activeSessionId().isEmpty()
            || !activeFence.activeSessionId().equals(cleanSession)
            || activeFence.generation() != expectedGeneration
            || isStationFenceExpired(activeFence, now)) {
          return "STALE_FENCE_TOKEN: Station '"
              + cleanStation
              + "' fence lease belongs to another session, expired, or was force-unlocked.";
        }
        try {
          touchStationFenceUnlocked(cleanStation, now);
        } catch (SQLException ex) {
          throw new IllegalStateException("Failed refreshing station fence for " + cleanStation, ex);
        }
        onAdmitted.run();
        return null;
      }
    } finally {
      mutex.unlock();
    }
  }

  public Optional<StationFenceRecord> getStationFence(String stationKey) {
    if (stationKey == null || stationKey.isBlank()) {
      return Optional.empty();
    }
    String cleanStation = stationKey.trim();
    synchronized (dbMonitor) {
      try (PreparedStatement ps =
          connection.prepareStatement(
              """
              SELECT station_key, active_session_id, generation, updated_at_ms
              FROM e1_station_fences
              WHERE station_key = ?
              """)) {
        ps.setString(1, cleanStation);
        try (ResultSet rs = ps.executeQuery()) {
          if (!rs.next()) {
            return Optional.empty();
          }
          return Optional.of(
              new StationFenceRecord(
                  rs.getString(1), rs.getString(2), rs.getLong(3), rs.getLong(4)));
        }
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed reading station fence for " + cleanStation, ex);
      }
    }
  }

  private long readStationFenceGenerationUnlocked(String cleanStation) throws SQLException {
    try (PreparedStatement ps =
        connection.prepareStatement(
            "SELECT generation FROM e1_station_fences WHERE station_key = ?")) {
      ps.setString(1, cleanStation);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() ? rs.getLong(1) : 0L;
      }
    }
  }

  private static String sanitizeKey(String value, String name) {
    if (value == null || value.isBlank()) {
      throw new IllegalArgumentException(name + " is required.");
    }
    return value.trim();
  }
}
