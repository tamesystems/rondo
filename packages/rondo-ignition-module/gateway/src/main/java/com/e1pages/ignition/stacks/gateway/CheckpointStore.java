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
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.ReentrantLock;

/**
 * Durable Ignition Gateway SQLite store ({@code journal_mode=WAL}, {@code synchronous=FULL}) for
 * pre-dispatch mutation checkpoints, bulk recovery ledgers, and per-(station, lockName) leases.
 */
public final class CheckpointStore implements Closeable {

  public static final long DEFAULT_LOCK_TTL_MS = 120_000L;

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
                expires_at_ms INTEGER NOT NULL,
                PRIMARY KEY (station_key, lock_name)
              )
              """);
        }
      } catch (Exception ex) {
        throw new IllegalStateException(
            "Failed to initialize Ignition Gateway SQLite checkpoint store at " + dbPath, ex);
      }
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
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed persisting checkpoint " + cleanKey, ex);
      }
    }
  }

  public void deleteCheckpoint(String stationKey, String storageKey) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanKey = sanitizeKey(storageKey, "storageKey");
    synchronized (dbMonitor) {
      try (PreparedStatement ps =
          connection.prepareStatement(
              "DELETE FROM e1_checkpoints WHERE station_key = ? AND storage_key = ?")) {
        ps.setString(1, cleanStation);
        ps.setString(2, cleanKey);
        ps.executeUpdate();
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed deleting checkpoint " + cleanKey, ex);
      }
    }
  }

  /**
   * Acquires an atomic lease lock for {@code (stationKey, lockName)}. Returns {@code false} if
   * another active owner holds the lock (caller should return HTTP 409 Conflict).
   */
  public boolean acquireLock(String stationKey, String lockName, String ownerId) {
    return acquireLock(stationKey, lockName, ownerId, DEFAULT_LOCK_TTL_MS);
  }

  public boolean acquireLock(String stationKey, String lockName, String ownerId, long ttlMs) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    ReentrantLock mutex =
        stationMutexes.computeIfAbsent(cleanStation + "::" + cleanLock, k -> new ReentrantLock());
    mutex.lock();
    try {
      long now = clock.millis();
      long expiresAt = now + Math.max(1_000L, ttlMs);
      synchronized (dbMonitor) {
        try (PreparedStatement sel =
            connection.prepareStatement(
                "SELECT owner_id, expires_at_ms FROM e1_locks WHERE station_key = ? AND lock_name = ?")) {
          sel.setString(1, cleanStation);
          sel.setString(2, cleanLock);
          try (ResultSet rs = sel.executeQuery()) {
            if (rs.next()) {
              String holder = rs.getString(1);
              long holderExpiry = rs.getLong(2);
              if (holderExpiry > now && !holder.equals(cleanOwner)) {
                return false;
              }
            }
          }
        }
        try (PreparedStatement upsert =
            connection.prepareStatement(
                """
                INSERT INTO e1_locks (station_key, lock_name, owner_id, expires_at_ms)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(station_key, lock_name)
                DO UPDATE SET owner_id = excluded.owner_id, expires_at_ms = excluded.expires_at_ms
                """)) {
          upsert.setString(1, cleanStation);
          upsert.setString(2, cleanLock);
          upsert.setString(3, cleanOwner);
          upsert.setLong(4, expiresAt);
          upsert.executeUpdate();
          return true;
        }
      }
    } catch (SQLException ex) {
      throw new IllegalStateException("Failed acquiring lock " + cleanLock, ex);
    } finally {
      mutex.unlock();
    }
  }

  public boolean renewLock(String stationKey, String lockName, String ownerId) {
    return renewLock(stationKey, lockName, ownerId, DEFAULT_LOCK_TTL_MS);
  }

  /**
   * Renews an active lease for {@code (stationKey, lockName)} ONLY when the lease has not
   * expired and is still held by {@code ownerId}. Returns {@code false} if lost or expired.
   */
  public boolean renewLock(String stationKey, String lockName, String ownerId, long ttlMs) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    ReentrantLock mutex =
        stationMutexes.computeIfAbsent(cleanStation + "::" + cleanLock, k -> new ReentrantLock());
    mutex.lock();
    try {
      long now = clock.millis();
      long nextExpiry = now + Math.max(1_000L, ttlMs);
      synchronized (dbMonitor) {
        try (PreparedStatement ps =
            connection.prepareStatement(
                """
                UPDATE e1_locks
                SET expires_at_ms = ?
                WHERE station_key = ? AND lock_name = ? AND owner_id = ? AND expires_at_ms > ?
                """)) {
          ps.setLong(1, nextExpiry);
          ps.setString(2, cleanStation);
          ps.setString(3, cleanLock);
          ps.setString(4, cleanOwner);
          ps.setLong(5, now);
          return ps.executeUpdate() > 0;
        }
      }
    } catch (SQLException ex) {
      throw new IllegalStateException("Failed renewing lock " + cleanLock, ex);
    } finally {
      mutex.unlock();
    }
  }

  /** Returns {@code true} iff {@code (stationKey, lockName)} is actively leased by {@code ownerId}. */
  public boolean isLockHeldBy(String stationKey, String lockName, String ownerId) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    String cleanOwner = sanitizeKey(ownerId, "ownerId");
    long now = clock.millis();
    synchronized (dbMonitor) {
      try (PreparedStatement ps =
          connection.prepareStatement(
              """
              SELECT 1 FROM e1_locks
              WHERE station_key = ? AND lock_name = ? AND owner_id = ? AND expires_at_ms > ?
              """)) {
        ps.setString(1, cleanStation);
        ps.setString(2, cleanLock);
        ps.setString(3, cleanOwner);
        ps.setLong(4, now);
        try (ResultSet rs = ps.executeQuery()) {
          return rs.next();
        }
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed checking lock " + cleanLock, ex);
      }
    }
  }

  public void releaseLock(String stationKey, String lockName, String ownerId) {
    String cleanStation = sanitizeKey(stationKey, "stationKey");
    String cleanLock = sanitizeKey(lockName, "lockName");
    synchronized (dbMonitor) {
      try (PreparedStatement ps =
          ownerId != null && !ownerId.isBlank()
              ? connection.prepareStatement(
                  "DELETE FROM e1_locks WHERE station_key = ? AND lock_name = ? AND owner_id = ?")
              : connection.prepareStatement(
                  "DELETE FROM e1_locks WHERE station_key = ? AND lock_name = ?")) {
        ps.setString(1, cleanStation);
        ps.setString(2, cleanLock);
        if (ownerId != null && !ownerId.isBlank()) {
          ps.setString(3, ownerId.trim());
        }
        ps.executeUpdate();
      } catch (SQLException ex) {
        throw new IllegalStateException("Failed releasing lock " + cleanLock, ex);
      }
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

  private static String sanitizeKey(String value, String name) {
    if (value == null || value.isBlank()) {
      throw new IllegalArgumentException(name + " is required.");
    }
    return value.trim();
  }
}
