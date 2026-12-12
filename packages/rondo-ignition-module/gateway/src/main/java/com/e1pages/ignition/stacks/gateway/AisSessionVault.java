package com.e1pages.ignition.stacks.gateway;

import java.time.Instant;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Strictly in-memory Gateway session token vault for per-session JDE AIS {@code /tokenrequest}
 * authentication. Tokens never leave the Gateway and are never written to disk or browser storage.
 */
public final class AisSessionVault {

  public record SessionToken(
      String token, String userId, String environment, String role, Instant issuedAt) {}

  private final ConcurrentHashMap<String, SessionToken> entries = new ConcurrentHashMap<>();

  public Optional<SessionToken> get(String sessionId, String profileId) {
    if (sessionId == null || sessionId.isBlank() || profileId == null || profileId.isBlank()) {
      return Optional.empty();
    }
    return Optional.ofNullable(entries.get(key(sessionId, profileId)));
  }

  public void put(String sessionId, String profileId, SessionToken token) {
    if (sessionId == null || sessionId.isBlank() || profileId == null || profileId.isBlank()) {
      throw new IllegalArgumentException("sessionId and profileId are required.");
    }
    entries.put(key(sessionId, profileId), token);
  }

  public void invalidate(String sessionId, String profileId) {
    if (sessionId == null || profileId == null) {
      return;
    }
    entries.remove(key(sessionId, profileId));
  }

  public void clear() {
    entries.clear();
  }

  private static String key(String sessionId, String profileId) {
    return sessionId.trim() + "::" + profileId.trim();
  }
}
