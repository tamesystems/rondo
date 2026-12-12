package com.e1pages.ignition.stacks.gateway;

import com.e1pages.ignition.stacks.common.ConnectionProfileConfig;
import com.inductiveautomation.ignition.common.gson.Gson;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

/**
 * Loads named JDE AIS connection profiles from Ignition 8.3's file-based JSON config
 * ({@code e1-stacks-profiles.json}) without exposing plaintext credentials in project exports.
 */
public final class ProfileRegistry {

  private static final Gson GSON = new Gson();

  private final Path configFile;
  private volatile Map<String, ConnectionProfileConfig> profiles = Map.of();

  public ProfileRegistry(Path configFile) {
    this.configFile = configFile;
    reload();
  }

  public ProfileRegistry(Map<String, ConnectionProfileConfig> inMemoryProfiles) {
    this.configFile = null;
    Map<String, ConnectionProfileConfig> copy = new LinkedHashMap<>();
    if (inMemoryProfiles != null) {
      copy.putAll(inMemoryProfiles);
    }
    this.profiles = Collections.unmodifiableMap(copy);
  }

  public void reload() {
    if (configFile == null || !Files.exists(configFile)) {
      return;
    }
    try {
      String raw = Files.readString(configFile, StandardCharsets.UTF_8);
      JsonObject root = GSON.fromJson(raw, JsonObject.class);
      if (root == null) {
        return;
      }
      Map<String, ConnectionProfileConfig> loaded = new LinkedHashMap<>();
      JsonArray array = root.has("profiles") && root.get("profiles").isJsonArray()
          ? root.getAsJsonArray("profiles")
          : null;
      if (array != null) {
        for (JsonElement elem : array) {
          ConnectionProfileConfig cfg = ConnectionProfileConfig.fromJson(elem.toString());
          loaded.put(cfg.profileId(), cfg);
        }
      }
      profiles = Collections.unmodifiableMap(loaded);
    } catch (IOException ex) {
      throw new IllegalStateException("Failed loading JDE AIS profiles from " + configFile, ex);
    }
  }

  public Optional<ConnectionProfileConfig> find(String profileId) {
    if (profileId == null || profileId.isBlank()) {
      return Optional.ofNullable(profiles.get("default"));
    }
    ConnectionProfileConfig direct = profiles.get(profileId.trim());
    if (direct != null) {
      return Optional.of(direct);
    }
    return Optional.ofNullable(profiles.get("default"));
  }

  public Map<String, ConnectionProfileConfig> all() {
    return profiles;
  }
}
