"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var appleTv_exports = {};
__export(appleTv_exports, {
  APPLE_TV_ACTIVITIES: () => APPLE_TV_ACTIVITIES,
  APPLE_TV_PLAYBACK_STATES: () => APPLE_TV_PLAYBACK_STATES,
  deriveAppleTvActivity: () => deriveAppleTvActivity,
  emptyAppleTvSnapshot: () => emptyAppleTvSnapshot
});
module.exports = __toCommonJS(appleTv_exports);
const APPLE_TV_PLAYBACK_STATES = [
  "unknown",
  "playing",
  "paused",
  "stopped",
  "interrupted",
  "seeking"
];
const APPLE_TV_ACTIVITIES = ["unknown", "off", "on", "paused", "playing"];
function deriveAppleTvActivity(snapshot) {
  if (snapshot.powerState === "asleep") {
    return "off";
  }
  if (snapshot.playbackState === "playing" || snapshot.playbackState === "seeking" || snapshot.isPlaying) {
    return "playing";
  }
  if (snapshot.playbackState === "paused" || snapshot.playbackState === "interrupted") {
    return "paused";
  }
  if (snapshot.powerState === "unknown" && snapshot.playbackState === "unknown") {
    return "unknown";
  }
  return "on";
}
function emptyAppleTvSnapshot() {
  return {
    powerState: "unknown",
    title: "",
    artist: "",
    album: "",
    app: "",
    appBundleId: "",
    duration: 0,
    position: 0,
    isPlaying: false,
    playbackState: "unknown",
    volumeAvailable: false,
    volume: 0,
    muted: false,
    capabilities: {
      remote: false,
      playback: false,
      power: false,
      nowPlaying: false,
      volume: false,
      apps: false
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  APPLE_TV_ACTIVITIES,
  APPLE_TV_PLAYBACK_STATES,
  deriveAppleTvActivity,
  emptyAppleTvSnapshot
});
//# sourceMappingURL=appleTv.js.map
