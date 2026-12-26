package com.e1pages.ignition.stacks.common;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;

/**
 * Enforces Ignition OPC-UA tag write allowlisting, exact-192 quality gating, SourceTimestamp
 * staleness bounds, and PLC heartbeat freshness against declared StackSpec / Gateway tag contracts
 * before any write reaches GatewayTagManager or JDE AIS.
 */
public final class TagAllowlistPolicy {

  public enum TagMode {
    READ,
    WRITE
  }

  public enum NormalizedQuality {
    GOOD,
    UNCERTAIN,
    BAD,
    UNKNOWN
  }

  public record TagReading(Object quality, long timestampMs, Object value) {
    public TagReading(Object quality, long timestampMs) {
      this(quality, timestampMs, null);
    }
  }

  public record DeclaredTag(
      String key,
      String tagPath,
      TagMode mode,
      boolean requireGoodQuality,
      long maxAgeMs,
      boolean heartbeat) {
    public DeclaredTag(String key, String tagPath, TagMode mode, boolean requireGoodQuality) {
      this(key, tagPath, mode, requireGoodQuality, 0L, false);
    }

    public DeclaredTag {
      if (key == null || key.isBlank()) {
        throw new IllegalArgumentException("Tag key is required.");
      }
      if (maxAgeMs < 0L) {
        throw new IllegalArgumentException("Tag maxAgeMs cannot be negative for " + key);
      }
      tagPath = tagPath == null ? "" : tagPath.trim();
      mode = Objects.requireNonNullElse(mode, TagMode.READ);
    }
  }

  public record Decision(boolean allowed, String resolvedTagPath, String reason) {
    public static Decision allow(String resolvedTagPath) {
      return new Decision(true, resolvedTagPath, "");
    }

    public static Decision deny(String reason) {
      return new Decision(false, "", reason);
    }
  }

  private final Map<String, DeclaredTag> declaredTags;
  private final Map<String, String> requiredReadPaths;
  private final boolean configured;
  private final String unconfiguredReason;

  public TagAllowlistPolicy(Map<String, DeclaredTag> declaredTags) {
    this(declaredTags, true, "");
  }

  private TagAllowlistPolicy(
      Map<String, DeclaredTag> declaredTags, boolean configured, String unconfiguredReason) {
    Map<String, DeclaredTag> copy = new LinkedHashMap<>();
    if (declaredTags != null) {
      copy.putAll(declaredTags);
    }
    this.declaredTags = Collections.unmodifiableMap(copy);
    Map<String, String> paths = new LinkedHashMap<>();
    for (DeclaredTag tag : copy.values()) {
      if (tag.mode() == TagMode.READ && (tag.requireGoodQuality() || tag.heartbeat())) {
        paths.put(tag.key(), tag.tagPath());
      }
    }
    this.requiredReadPaths = Collections.unmodifiableMap(paths);
    this.configured = configured;
    this.unconfiguredReason = unconfiguredReason == null ? "" : unconfiguredReason;
  }

  /** Creates a fail-closed policy used when Gateway profiles.json omits a "tags" policy section. */
  public static TagAllowlistPolicy unconfigured(String reason) {
    String clean =
        reason != null && !reason.isBlank()
            ? reason.trim()
            : "Gateway profiles.json is missing a 'tags' policy; mutations are blocked fail-closed.";
    return new TagAllowlistPolicy(Map.of(), false, clean);
  }

  public boolean isConfigured() {
    return configured;
  }

  public Map<String, DeclaredTag> declaredTags() {
    return declaredTags;
  }

  public Map<String, String> requiredReadPaths() {
    return requiredReadPaths;
  }

  /**
   * Merges two policies (for example Gateway allowlist + active Mode A catalog spec tags).
   * Declared tags from {@code overlay} fill keys absent from {@code this}; existing keys keep
   * their stricter Gateway declaration.
   */
  public TagAllowlistPolicy mergedWith(TagAllowlistPolicy overlay) {
    if (overlay == null || overlay.declaredTags.isEmpty()) {
      return this;
    }
    Map<String, DeclaredTag> combined = new LinkedHashMap<>(this.declaredTags);
    for (Map.Entry<String, DeclaredTag> entry : overlay.declaredTags.entrySet()) {
      combined.putIfAbsent(entry.getKey(), entry.getValue());
    }
    return new TagAllowlistPolicy(combined, this.configured || overlay.configured, "");
  }

  /**
   * Normalizes Ignition / OPC-UA quality labels or numeric status codes into 4 canonical buckets.
   * Only exact OPC-UA Good code {@code 192} or canonical {@code Good} / {@code Good_Unspecified} /
   * {@code Good_Data} counts as {@link NormalizedQuality#GOOD}. Unsafe Ignition "Good" subcodes
   * ({@code Good_WritePending=2}, {@code Good_Provisional=200}, {@code Good_Initial=201},
   * {@code Good_Overload=202}, {@code Good_LocalOverride}, {@code Good_Clamped}) fail closed as
   * {@link NormalizedQuality#UNCERTAIN}.
   */
  public static NormalizedQuality normalizeQuality(Object rawQuality) {
    if (rawQuality == null) {
      return NormalizedQuality.UNKNOWN;
    }
    if (rawQuality instanceof TagReading reading) {
      return normalizeQuality(reading.quality());
    }
    if (rawQuality instanceof Number num) {
      int code = num.intValue();
      if (num.doubleValue() == 192.0) {
        return NormalizedQuality.GOOD;
      }
      if (code == 2 || code == 200 || code == 201 || code == 202 || code == 216) {
        return NormalizedQuality.UNCERTAIN;
      }
      return NormalizedQuality.UNKNOWN;
    }
    if (!(rawQuality instanceof String label)) {
      return NormalizedQuality.UNKNOWN;
    }
    String text = label.trim().toLowerCase(Locale.ROOT);
    if (text.isEmpty() || text.equals("unknown")) {
      return NormalizedQuality.UNKNOWN;
    }
    if (text.equals("good") || text.equals("good_unspecified") || text.equals("good_data")) {
      return NormalizedQuality.GOOD;
    }
    if (text.startsWith("good_") || text.startsWith("good ")) {
      return NormalizedQuality.UNCERTAIN;
    }
    if (text.startsWith("uncertain")) {
      return NormalizedQuality.UNCERTAIN;
    }
    return NormalizedQuality.BAD;
  }

  /** Checks whether a writeTag action for {@code tagKey} is permitted against the allowlist. */
  public Decision authorizeWrite(String tagKey, Map<String, String> designerTagOutputs) {
    return authorizeWrite(tagKey, designerTagOutputs, null);
  }

  /**
   * Checks whether a writeTag action for {@code tagKey} is permitted against the allowlist and
   * verifies that Designer {@code tagOutputs} and any browser-claimed {@code tagPath} do not
   * redirect the write away from the declared/authorized Ignition tag path (M3 / GC-2.5).
   */
  public Decision authorizeWrite(
      String tagKey, Map<String, String> designerTagOutputs, String claimedTagPath) {
    if (tagKey == null || tagKey.isBlank()) {
      return Decision.deny("Tag key is blank.");
    }
    DeclaredTag spec = declaredTags.get(tagKey.trim());
    if (spec == null) {
      return Decision.deny(
          "Tag '" + tagKey + "' is not declared in StackSpec.tags and cannot be written.");
    }
    if (spec.mode() != TagMode.WRITE) {
      return Decision.deny("Tag '" + tagKey + "' is read-only and cannot be written by writeTag.");
    }
    String overridePath =
        designerTagOutputs != null ? designerTagOutputs.getOrDefault(tagKey, "").trim() : "";
    if (!spec.tagPath().isEmpty()
        && !overridePath.isEmpty()
        && !overridePath.equals(spec.tagPath())) {
      return Decision.deny(
          "Designer tagOutputs path '"
              + overridePath
              + "' mismatches declared tagPath '"
              + spec.tagPath()
              + "' for tag '"
              + tagKey
              + "'.");
    }
    String targetPath = !spec.tagPath().isEmpty() ? spec.tagPath() : overridePath;
    if (targetPath.isEmpty()) {
      return Decision.deny(
          "Writable tag '" + tagKey + "' has no Ignition tag path configured in props.tagOutputs or defaultPath.");
    }
    String claimed = claimedTagPath != null ? claimedTagPath.trim() : "";
    if (!claimed.isEmpty() && !claimed.equals(targetPath)) {
      return Decision.deny(
          "Claimed tagPath '"
              + claimed
              + "' mismatches authorized Ignition tag path '"
              + targetPath
              + "' for tag '"
              + tagKey
              + "'.");
    }
    return Decision.allow(targetPath);
  }

  /**
   * Verifies that Gateway tag policy is configured and all declared read tags with
   * {@code requireGoodQuality == true} (or {@code heartbeat == true}) currently hold exact-192
   * {@code GOOD} OPC-UA quality and fresh {@code SourceTimestamp} before a JDE mutation is sent.
   */
  public Decision verifyMutationInputQualities(Map<String, Object> tagQualities) {
    return verifyMutationInputQualities(tagQualities, System.currentTimeMillis());
  }

  public Decision verifyMutationInputQualities(Map<String, Object> tagQualities, long nowMs) {
    if (!configured) {
      return Decision.deny("PLC tag policy missing: " + unconfiguredReason);
    }
    for (String key : requiredReadPaths.keySet()) {
      DeclaredTag tag = declaredTags.get(key);
      Object raw = tagQualities != null ? tagQualities.get(key) : null;
      NormalizedQuality quality = normalizeQuality(raw);
      if (quality != NormalizedQuality.GOOD) {
        return Decision.deny(
            "PLC tag '"
                + key
                + "' has quality "
                + quality.name()
                + "; JDE mutation blocked until tag quality returns to exact Good (192).");
      }
      if (tag != null && (tag.maxAgeMs() > 0L || tag.heartbeat())) {
        long limitMs = tag.maxAgeMs() > 0L ? tag.maxAgeMs() : 10_000L;
        if (!(raw instanceof TagReading reading) || reading.timestampMs() <= 0L) {
          return Decision.deny(
              "PLC tag '"
                  + key
                  + "' is missing a SourceTimestamp required for freshness verification.");
        }
        long ageMs = nowMs - reading.timestampMs();
        if (ageMs > limitMs) {
          String kind = tag.heartbeat() ? "PLC heartbeat tag" : "PLC tag";
          return Decision.deny(
              kind
                  + " '"
                  + key
                  + "' is stale ("
                  + ageMs
                  + " ms old; max "
                  + limitMs
                  + " ms); JDE mutation blocked.");
        }
        if (tag.heartbeat() && (reading.value() == null || Boolean.FALSE.equals(reading.value()))) {
          return Decision.deny(
              "PLC heartbeat tag '" + key + "' is inactive; JDE mutation blocked.");
        }
      }
    }
    return Decision.allow("");
  }
}
