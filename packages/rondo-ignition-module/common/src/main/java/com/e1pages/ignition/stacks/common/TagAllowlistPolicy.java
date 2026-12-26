package com.e1pages.ignition.stacks.common;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;

/**
 * Enforces Ignition OPC-UA tag write allowlisting and quality gating against declared StackSpec
 * tag contracts before any write reaches GatewayTagManager.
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

  public record DeclaredTag(
      String key, String tagPath, TagMode mode, boolean requireGoodQuality) {
    public DeclaredTag {
      if (key == null || key.isBlank()) {
        throw new IllegalArgumentException("Tag key is required.");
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

  public TagAllowlistPolicy(Map<String, DeclaredTag> declaredTags) {
    Map<String, DeclaredTag> copy = new LinkedHashMap<>();
    if (declaredTags != null) {
      copy.putAll(declaredTags);
    }
    this.declaredTags = Collections.unmodifiableMap(copy);
    Map<String, String> paths = new LinkedHashMap<>();
    for (DeclaredTag tag : copy.values()) {
      if (tag.mode() == TagMode.READ && tag.requireGoodQuality()) {
        paths.put(tag.key(), tag.tagPath());
      }
    }
    this.requiredReadPaths = Collections.unmodifiableMap(paths);
  }

  public Map<String, String> requiredReadPaths() {
    return requiredReadPaths;
  }

  /** Normalizes Ignition / OPC-UA quality labels or numeric status codes into 4 canonical buckets. */
  public static NormalizedQuality normalizeQuality(Object rawQuality) {
    if (rawQuality == null) {
      return NormalizedQuality.UNKNOWN;
    }
    if (rawQuality instanceof Number num) {
      // Arbitrary positive numbers (including uncertain quality 64) are not proof of Good.
      return num.doubleValue() == 192 ? NormalizedQuality.GOOD : NormalizedQuality.UNKNOWN;
    }
    if (!(rawQuality instanceof String label)) {
      return NormalizedQuality.UNKNOWN;
    }
    String text = label.trim().toLowerCase(Locale.ROOT);
    if (text.isEmpty() || text.equals("unknown")) {
      return NormalizedQuality.UNKNOWN;
    }
    if (text.equals("good") || text.startsWith("good_") || text.startsWith("good ")) {
      return NormalizedQuality.GOOD;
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
   * Verifies that all declared read tags with {@code requireGoodQuality == true} currently hold
   * {@code GOOD} OPC-UA quality before a JDE mutation is dispatched.
   */
  public Decision verifyMutationInputQualities(Map<String, Object> tagQualities) {
    for (String key : requiredReadPaths.keySet()) {
      Object raw = tagQualities != null ? tagQualities.get(key) : null;
      NormalizedQuality quality = normalizeQuality(raw);
      if (quality != NormalizedQuality.GOOD) {
        return Decision.deny(
            "PLC tag '"
                + key
                + "' has quality "
                + quality.name()
                + "; JDE mutation blocked until tag quality returns to Good.");
      }
    }
    return Decision.allow("");
  }
}
