package com.e1pages.ignition.stacks.common;

import com.inductiveautomation.ignition.common.gson.Gson;
import com.inductiveautomation.ignition.common.gson.GsonBuilder;
import java.net.URI;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;

/**
 * Named JD Edwards EnterpriseOne AIS connection profile stored in Ignition 8.3 Gateway JSON config.
 * Never holds plaintext credentials—secrets resolve via OIDC passthrough, Gateway session vault, or
 * Ignition 8.3 SecretProvider references.
 */
public record ConnectionProfileConfig(
    String profileId,
    String baseUrl,
    AuthMode authMode,
    String secretProvider,
    String secretName,
    int timeoutMs,
    int maxResponseBytes,
    boolean allowInsecureHttp,
    String allowedOrchPrefix,
    String catalogOrchName,
    List<String> readOnlyOrchestrations) {

  public ConnectionProfileConfig(
      String profileId,
      String baseUrl,
      AuthMode authMode,
      String secretProvider,
      String secretName,
      int timeoutMs,
      int maxResponseBytes,
      boolean allowInsecureHttp,
      String allowedOrchPrefix,
      String catalogOrchName) {
    this(
        profileId,
        baseUrl,
        authMode,
        secretProvider,
        secretName,
        timeoutMs,
        maxResponseBytes,
        allowInsecureHttp,
        allowedOrchPrefix,
        catalogOrchName,
        List.of());
  }

  public static final int DEFAULT_TIMEOUT_MS = 30_000;
  public static final int DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
  public static final int MIN_TIMEOUT_MS = 1_000;
  public static final int MAX_TIMEOUT_MS = 300_000;

  private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();

  public enum AuthMode {
    OIDC("oidc"),
    TOKEN("token"),
    SERVICE_ACCOUNT("serviceAccount");

    private final String wireValue;

    AuthMode(String wireValue) {
      this.wireValue = wireValue;
    }

    public String wireValue() {
      return wireValue;
    }

    public static AuthMode fromWire(String raw) {
      if (raw == null || raw.isBlank()) {
        return OIDC;
      }
      for (AuthMode mode : values()) {
        if (mode.wireValue.equalsIgnoreCase(raw.trim()) || mode.name().equalsIgnoreCase(raw.trim())) {
          return mode;
        }
      }
      throw new IllegalArgumentException("Unsupported JDE AIS authMode: " + raw);
    }
  }

  public ConnectionProfileConfig {
    profileId = requireNonBlank(profileId, "profileId");
    baseUrl = normalizeBaseUrl(baseUrl);
    authMode = Objects.requireNonNullElse(authMode, AuthMode.OIDC);
    secretProvider = blankToEmpty(secretProvider);
    secretName = blankToEmpty(secretName);
    if (timeoutMs <= 0) {
      timeoutMs = DEFAULT_TIMEOUT_MS;
    }
    if (timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
      throw new IllegalArgumentException(
          "timeoutMs must be between " + MIN_TIMEOUT_MS + " and " + MAX_TIMEOUT_MS);
    }
    if (maxResponseBytes <= 0) {
      maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES;
    }
    allowedOrchPrefix = blankToEmpty(allowedOrchPrefix);
    catalogOrchName = blankToEmpty(catalogOrchName);
    readOnlyOrchestrations = normalizeReadOnlyOrchestrations(readOnlyOrchestrations);
    validateEndpointScheme(baseUrl, allowInsecureHttp);
  }

  public boolean isReadOnlyOrchestration(String orchestrationName) {
    if (orchestrationName == null || orchestrationName.isBlank()) {
      return false;
    }
    String clean = orchestrationName.trim();
    return isOrchestrationAllowed(clean) && readOnlyOrchestrations.contains(clean);
  }

  public boolean isOrchestrationAllowed(String orchestrationName) {
    if (orchestrationName == null || orchestrationName.isBlank()) {
      return false;
    }
    String clean = orchestrationName.trim();
    if (!catalogOrchName.isEmpty() && clean.equals(catalogOrchName)) {
      return true;
    }
    if (allowedOrchPrefix.isEmpty()) {
      return true;
    }
    for (String rawPrefix : allowedOrchPrefix.split(",")) {
      String prefix = rawPrefix.trim();
      if (!prefix.isEmpty() && clean.startsWith(prefix)) {
        return true;
      }
    }
    return false;
  }

  public String toJson() {
    return GSON.toJson(this);
  }

  public static ConnectionProfileConfig fromJson(String json) {
    ConnectionProfileConfig parsed = GSON.fromJson(json, ConnectionProfileConfig.class);
    if (parsed == null) {
      throw new IllegalArgumentException("Connection profile JSON was empty.");
    }
    return new ConnectionProfileConfig(
        parsed.profileId,
        parsed.baseUrl,
        parsed.authMode,
        parsed.secretProvider,
        parsed.secretName,
        parsed.timeoutMs,
        parsed.maxResponseBytes,
        parsed.allowInsecureHttp,
        parsed.allowedOrchPrefix,
        parsed.catalogOrchName,
        parsed.readOnlyOrchestrations);
  }

  private static List<String> normalizeReadOnlyOrchestrations(List<String> raw) {
    if (raw == null || raw.isEmpty()) {
      return List.of();
    }
    Set<String> cleaned = new LinkedHashSet<>();
    for (String entry : raw) {
      cleaned.add(requireNonBlank(entry, "readOnlyOrchestrations entry"));
    }
    return List.copyOf(cleaned);
  }

  private static String requireNonBlank(String value, String fieldName) {
    if (value == null || value.isBlank()) {
      throw new IllegalArgumentException(fieldName + " is required.");
    }
    return value.trim();
  }

  private static String blankToEmpty(String value) {
    return value == null ? "" : value.trim();
  }

  private static String normalizeBaseUrl(String raw) {
    String clean = requireNonBlank(raw, "baseUrl");
    while (clean.endsWith("/")) {
      clean = clean.substring(0, clean.length() - 1);
    }
    return clean;
  }

  private static void validateEndpointScheme(String url, boolean allowInsecureHttp) {
    URI uri = URI.create(url);
    String scheme = uri.getScheme();
    if (scheme == null) {
      throw new IllegalArgumentException("baseUrl must include https:// scheme.");
    }
    if ("https".equalsIgnoreCase(scheme)) {
      return;
    }
    if ("http".equalsIgnoreCase(scheme) && allowInsecureHttp) {
      return;
    }
    throw new IllegalArgumentException(
        "JDE AIS baseUrl must use HTTPS unless allowInsecureHttp is explicitly enabled for non-prod Gateways.");
  }
}
