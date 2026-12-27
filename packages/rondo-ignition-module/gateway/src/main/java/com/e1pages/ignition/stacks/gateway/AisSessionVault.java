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

  public record PerspectiveSessionBinding(String perspectiveSessionId, String userId) {}

  private final ConcurrentHashMap<String, SessionToken> entries = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<String, String> oidcBearers = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<String, PerspectiveSessionBinding> perspectiveTokens =
      new ConcurrentHashMap<>();
  private final Object perspectiveLifecycleLock = new Object();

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

  /** Registers a Gateway-minted capability token mapping a Perspective WebSocket session to HTTP routes. */
  public void registerPerspectiveSessionToken(
      String token, String perspectiveSessionId, String userId) {
    registerPerspectiveDelegateSession(token, perspectiveSessionId, userId, "");
  }

  /**
   * Atomically registers a Perspective delegate token and optional OIDC bearer under {@link
   * #perspectiveLifecycleLock} so concurrent delegate shutdown cleanup cannot interleave and
   * revoke a newly mounted replacement delegate's bearer or station fence.
   */
  public void registerPerspectiveDelegateSession(
      String token, String perspectiveSessionId, String userId, String oidcBearer) {
    synchronized (perspectiveLifecycleLock) {
      if (token != null
          && !token.isBlank()
          && perspectiveSessionId != null
          && !perspectiveSessionId.isBlank()) {
        String cleanUser = userId != null ? userId.trim() : "";
        perspectiveTokens.put(
            token.trim(), new PerspectiveSessionBinding(perspectiveSessionId.trim(), cleanUser));
      }
      if (oidcBearer != null && !oidcBearer.isBlank()) {
        if (perspectiveSessionId != null && !perspectiveSessionId.isBlank()) {
          oidcBearers.put(perspectiveSessionId.trim(), oidcBearer.trim());
        }
        if (userId != null && !userId.isBlank()) {
          oidcBearers.put("user:" + userId.trim(), oidcBearer.trim());
        }
      }
    }
  }

  public Optional<PerspectiveSessionBinding> resolvePerspectiveSessionToken(String token) {
    if (token == null || token.isBlank()) {
      return Optional.empty();
    }
    return Optional.ofNullable(perspectiveTokens.get(token.trim()));
  }

  public void revokePerspectiveSessionToken(String token) {
    if (token == null || token.isBlank()) {
      return;
    }
    synchronized (perspectiveLifecycleLock) {
      perspectiveTokens.remove(token.trim());
    }
  }

  /**
   * Returns true when at least one active Perspective component delegate in {@code
   * perspectiveSessionId} still holds a live Gateway-minted capability token.
   */
  public boolean hasActivePerspectiveTokensForSession(String perspectiveSessionId) {
    if (perspectiveSessionId == null || perspectiveSessionId.isBlank()) {
      return false;
    }
    String cleanSession = perspectiveSessionId.trim();
    synchronized (perspectiveLifecycleLock) {
      for (PerspectiveSessionBinding binding : perspectiveTokens.values()) {
        if (binding != null && cleanSession.equals(binding.perspectiveSessionId())) {
          return true;
        }
      }
      return false;
    }
  }

  private boolean hasActivePerspectiveTokensForUserUnlocked(String cleanUser) {
    if (cleanUser.isEmpty()) {
      return false;
    }
    for (PerspectiveSessionBinding binding : perspectiveTokens.values()) {
      if (binding != null && cleanUser.equals(binding.userId())) {
        return true;
      }
    }
    return false;
  }

  /**
   * Atomically revokes {@code token} and, only when no sibling or newly mounted replacement
   * delegate remains active in {@code perspectiveSessionId}, invalidates session OIDC bearers and
   * invokes {@code onLastSessionTokenRevoked} while holding {@link #perspectiveLifecycleLock}.
   *
   * @return {@code true} if this was the last active delegate for the session and cleanup ran.
   */
  public boolean revokePerspectiveTokenAndCleanupSession(
      String token,
      String perspectiveSessionId,
      String userId,
      Runnable onLastSessionTokenRevoked) {
    String cleanSession = perspectiveSessionId != null ? perspectiveSessionId.trim() : "";
    String cleanUser = userId != null ? userId.trim() : "";
    synchronized (perspectiveLifecycleLock) {
      if (token != null && !token.isBlank()) {
        perspectiveTokens.remove(token.trim());
      }
      if (cleanSession.isEmpty() || hasActivePerspectiveTokensForSession(cleanSession)) {
        return false;
      }
      oidcBearers.remove(cleanSession);
      if (!cleanUser.isEmpty() && !hasActivePerspectiveTokensForUserUnlocked(cleanUser)) {
        oidcBearers.remove("user:" + cleanUser);
      }
      if (onLastSessionTokenRevoked != null) {
        onLastSessionTokenRevoked.run();
      }
      return true;
    }
  }

  public void clear() {
    entries.clear();
    oidcBearers.clear();
    perspectiveTokens.clear();
  }

  private static String key(String sessionId, String profileId) {
    return sessionId.trim() + "::" + profileId.trim();
  }
}
