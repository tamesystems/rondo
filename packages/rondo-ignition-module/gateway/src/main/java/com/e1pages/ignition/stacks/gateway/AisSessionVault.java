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
  private final ConcurrentHashMap<String, String> oidcBearers = new ConcurrentHashMap<>();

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

  /** Stores a server-side Perspective OIDC access token strictly in Gateway RAM. */
  public void putOidcBearer(String lookupKey, String bearerToken) {
    if (lookupKey == null || lookupKey.isBlank() || bearerToken == null || bearerToken.isBlank()) {
      return;
    }
    oidcBearers.put(lookupKey.trim(), bearerToken.trim());
  }

  /** Resolves a server-side OIDC bearer token by session ID or authenticated principal name. */
  public Optional<String> getOidcBearer(String sessionId, String userId) {
    if (sessionId != null && !sessionId.isBlank()) {
      String bySession = oidcBearers.get(sessionId.trim());
      if (bySession != null && !bySession.isBlank()) {
        return Optional.of(bySession);
      }
    }
    if (userId != null && !userId.isBlank()) {
      String byUser = oidcBearers.get("user:" + userId.trim());
      if (byUser != null && !byUser.isBlank()) {
        return Optional.of(byUser);
      }
    }
    return Optional.empty();
  }

  public void invalidateOidcBearer(String lookupKey) {
    if (lookupKey != null && !lookupKey.isBlank()) {
      oidcBearers.remove(lookupKey.trim());
    }
  }

  public void clear() {
    entries.clear();
    oidcBearers.clear();
  }

  private static String key(String sessionId, String profileId) {
    return sessionId.trim() + "::" + profileId.trim();
  }
}
