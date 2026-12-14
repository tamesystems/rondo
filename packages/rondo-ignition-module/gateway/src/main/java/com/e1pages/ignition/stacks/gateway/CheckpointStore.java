package com.e1pages.ignition.stacks.gateway;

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
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.ReentrantLock;

/**
 * Durable Ignition Gateway SQLite store ({@code journal_mode=WAL}, {@code synchronous=FULL}) for
 * pre-dispatch mutation checkpoints, bulk recovery ledgers, and per-(station, lockName) fenced
 * leases.
 */
public final class CheckpointStore implements Closeable {

  public static final long DEFAULT_LOCK_TTL_MS = 120_000L;

  public record LockLease(String ownerId, String fenceToken, long expiresAtMs) {}

  private final Path dbPath;
  private final Clock clock;
  private final Object dbMonitor = new Object();
  private final ConcurrentHashMap<String, ReentrantLock> stationMutexes = new ConcurrentHashMap<>();
  private Connection connection;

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
                storage_key TEXT NOT NULL,
                value_json TEXT NOT NULL,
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
                expires_at_ms INTEGER NOT NULL,
                PRIMARY KEY (station_key, lock_name)
              )
              """);
          ensureFenceTokenColumn(stmt);
        }
      } catch (Exception ex) {
        throw new IllegalStateException(
            "Failed to initialize Ignition Gateway SQLite checkpoint store at " + dbPath, ex);
      }
    }
  }

  private static void ensureFenceTokenColumn(Statement stmt) throws SQLException {
    boolean hasFenceToken = false;
    try (ResultSet rs = stmt.executeQuery("PRAGMA table_info(e1_locks)")) {
      while (rs.next()) {
        if ("fence_token".equalsIgnoreCase(rs.getString("name"))) {
          hasFenceToken = true;
          break;
        }
      }
    }
    if (!hasFenceToken) {
      stmt.execute("ALTER TABLE e1_locks ADD COLUMN fence_token TEXT NOT NULL DEFAULT ''");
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
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanKey = sanitizeKey(storageKey, "storageKey");
    synchronized (dbMonitor) {
      try (PreparedStatement ps =
          connection.prepareStatement(
              "SELECT value_json FROM e1_checkpoints WHERE station_key = ? AND storage_key = ?")) {
        ps.setString(1, cleanStation);
        ps.setString(2, cleanKey);
        try (ResultSet rs = ps.executeQuery()) {
          return rs.next() ? Optional.ofNullable(rs.getString(1)) : Optional.empty();
        }
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed reading checkpoint " + cleanKey, ex);
      }
    }
  }

  public void putCheckpoint(String stationKey, String storageKey, String valueJson) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanKey = sanitizeKey(storageKey, "storageKey");
    Objects.requireNonNull(valueJson, "valueJson is required");
    long now = clock.millis();
    synchronized (dbMonitor) {
      try {
        upsertCheckpointStatement(cleanStation, cleanKey, valueJson, now);
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed persisting checkpoint " + cleanKey, ex);
      }
    }
  }

  /**
   * Atomically verifies an active server-minted lease fence and persists the checkpoint inside a
   * single {@code BEGIN IMMEDIATE} transaction. Returns {@code false} without mutating SQLite if
   * the lease has expired, been released, or belongs to a different owner/fence token.
   */
  public boolean putCheckpointFenced(
      String stationKey,
      String storageKey,
      String valueJson,
      String lockName,
      String ownerId,
      String fenceToken) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanKey = sanitizeKey(storageKey, "storageKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    String cleanFence = sanitizeKey(fenceToken, "fenceToken");
    Objects.requireNonNull(valueJson, "valueJson is required");
    long now = clock.millis();
    synchronized (dbMonitor) {
      return runImmediateTransaction(
          "fenced checkpoint write " + cleanKey,
          () -> {
            if (!isLockHeldByFenceUnlocked(cleanStation, cleanLock, cleanOwner, cleanFence, now)) {
              return false;
            }
            upsertCheckpointStatement(cleanStation, cleanKey, valueJson, now);
            return true;
          });
    }
  }

  public void deleteCheckpoint(String stationKey, String storageKey) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanKey = sanitizeKey(storageKey, "storageKey");
    synchronized (dbMonitor) {
      try {
        deleteCheckpointStatement(cleanStation, cleanKey);
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed deleting checkpoint " + cleanKey, ex);
      }
    }
  }

  /**
   * Atomically verifies an active server-minted lease fence and deletes the checkpoint inside a
   * single {@code BEGIN IMMEDIATE} transaction. Returns {@code false} without mutating SQLite if
   * the lease has expired, been released, or belongs to a different owner/fence token.
   */
  public boolean deleteCheckpointFenced(
      String stationKey,
      String storageKey,
      String lockName,
      String ownerId,
      String fenceToken) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanKey = sanitizeKey(storageKey, "storageKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    String cleanFence = sanitizeKey(fenceToken, "fenceToken");
    long now = clock.millis();
    synchronized (dbMonitor) {
      return runImmediateTransaction(
          "fenced checkpoint delete " + cleanKey,
          () -> {
            if (!isLockHeldByFenceUnlocked(cleanStation, cleanLock, cleanOwner, cleanFence, now)) {
              return false;
            }
            deleteCheckpointStatement(cleanStation, cleanKey);
            return true;
          });
    }
  }

  /**
   * Acquires an atomic lease lock for {@code (stationKey, lockName)}. Returns {@code false} if an
   * active unexpired lease already exists (caller should return HTTP 409 Conflict).
   */
  public boolean acquireLock(String stationKey, String lockName, String ownerId) {
    return acquireLockLease(stationKey, lockName, ownerId, DEFAULT_LOCK_TTL_MS).isPresent();
  }

  public boolean acquireLock(String stationKey, String lockName, String ownerId, long ttlMs) {
    return acquireLockLease(stationKey, lockName, ownerId, ttlMs).isPresent();
  }

  /**
   * Atomically acquires an exclusive lease for {@code (stationKey, lockName)} under {@code BEGIN
   * IMMEDIATE} using a single conditional SQL upsert that only succeeds when no unexpired lease
   * exists, minting a fresh server-side fencing token on every acquisition.
   */
  public Optional<LockLease> acquireLockLease(String stationKey, String lockName, String ownerId) {
    return acquireLockLease(stationKey, lockName, ownerId, DEFAULT_LOCK_TTL_MS);
  }

  public Optional<LockLease> acquireLockLease(
      String stationKey, String lockName, String ownerId, long ttlMs) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    ReentrantLock mutex =
        stationMutexes.computeIfAbsent(cleanStation + "::" + cleanLock, k -> new ReentrantLock());
    mutex.lock();
    try {
      long now = clock.millis();
      long expiresAt = now + Math.max(1_000L, ttlMs);
      String fenceToken = "ft-" + UUID.randomUUID();
      synchronized (dbMonitor) {
        boolean acquired =
            runImmediateTransaction(
                "acquire lock " + cleanLock,
                () -> {
                  try (PreparedStatement upsert =
                      connection.prepareStatement(
                          """
                          INSERT INTO e1_locks (station_key, lock_name, owner_id, fence_token, expires_at_ms)
                          VALUES (?, ?, ?, ?, ?)
                          ON CONFLICT(station_key, lock_name)
                          DO UPDATE SET
                            owner_id = excluded.owner_id,
                            fence_token = excluded.fence_token,
                            expires_at_ms = excluded.expires_at_ms
                          WHERE e1_locks.expires_at_ms <= ?
                          """)) {
                    upsert.setString(1, cleanStation);
                    upsert.setString(2, cleanLock);
                    upsert.setString(3, cleanOwner);
                    upsert.setString(4, fenceToken);
                    upsert.setLong(5, expiresAt);
                    upsert.setLong(6, now);
                    return upsert.executeUpdate() == 1;
                  }
                });
        return acquired
            ? Optional.of(new LockLease(cleanOwner, fenceToken, expiresAt))
            : Optional.empty();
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
   * and matches both {@code ownerId} and {@code fenceToken}. Returns {@code false} if lost,
   * superseded, or expired.
   */
  public boolean renewLock(
      String stationKey, String lockName, String ownerId, String fenceToken, long ttlMs) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    String cleanFence = sanitizeKey(fenceToken, "fenceToken");
    ReentrantLock mutex =
        stationMutexes.computeIfAbsent(cleanStation + "::" + cleanLock, k -> new ReentrantLock());
    mutex.lock();
    try {
      long now = clock.millis();
      long nextExpiry = now + Math.max(1_000L, ttlMs);
      synchronized (dbMonitor) {
        return runImmediateTransaction(
            "renew lock " + cleanLock,
            () -> {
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
    long now = clock.millis();
    synchronized (dbMonitor) {
      try {
        return isLockHeldByFenceUnlocked(cleanStation, cleanLock, cleanOwner, cleanFence, now);
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed checking lock " + cleanLock, ex);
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

  private void upsertCheckpointStatement(
      String cleanStation, String cleanKey, String valueJson, long now) throws SQLException {
    try (PreparedStatement ps =
        connection.prepareStatement(
            """
            INSERT INTO e1_checkpoints (station_key, storage_key, value_json, updated_at_ms)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(station_key, storage_key)
            DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms
            """)) {
      ps.setString(1, cleanStation);
      ps.setString(2, cleanKey);
      ps.setString(3, valueJson);
      ps.setLong(4, now);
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

  private boolean isLockHeldByFenceUnlocked(
      String cleanStation, String cleanLock, String cleanOwner, String cleanFence, long now)
      throws SQLException {
    try (PreparedStatement ps =
        connection.prepareStatement(
            """
            SELECT 1 FROM e1_locks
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
        return rs.next();
      }
    }
  }

  @FunctionalInterface
  private interface SqlBooleanWork {
    boolean run() throws SQLException;
  }

  private boolean runImmediateTransaction(String label, SqlBooleanWork work) {
    try (Statement stmt = connection.createStatement()) {
      stmt.execute("BEGIN IMMEDIATE");
      boolean committed = false;
      try {
        boolean result = work.run();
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

  private static String sanitizeKey(String value, String name) {
    if (value == null || value.isBlank()) {
      throw new IllegalArgumentException(name + " is required.");
    }
    return value.trim();
  }
}
