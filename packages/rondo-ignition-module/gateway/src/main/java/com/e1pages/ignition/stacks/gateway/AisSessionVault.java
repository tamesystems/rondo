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
    if (token == null
        || token.isBlank()
        || perspectiveSessionId == null
        || perspectiveSessionId.isBlank()) {
      return;
    }
    String cleanUser = userId != null ? userId.trim() : "";
    perspectiveTokens.put(
        token.trim(), new PerspectiveSessionBinding(perspectiveSessionId.trim(), cleanUser));
  }

  public Optional<PerspectiveSessionBinding> resolvePerspectiveSessionToken(String token) {
    if (token == null || token.isBlank()) {
      return Optional.empty();
    }
    return Optional.ofNullable(perspectiveTokens.get(token.trim()));
  }

  public void revokePerspectiveSessionToken(String token) {
    if (token != null && !token.isBlank()) {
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
    for (PerspectiveSessionBinding binding : perspectiveTokens.values()) {
      if (binding != null && cleanSession.equals(binding.perspectiveSessionId())) {
        return true;
      }
    }
    return false;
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
