import videojs, { VideoJsPlayer } from "video.js";
import {
  CaptionsToggle,
  HandyMenu,
  PlayerSettingsMenu,
} from "./player-settings";

export interface ISource extends videojs.Tech.SourceObject {
  label?: string;
  errored?: boolean;
}

class SourceSelectorPlugin extends videojs.getPlugin("plugin") {
  readonly settings: PlayerSettingsMenu;
  readonly handy: HandyMenu;
  private captions: CaptionsToggle;
  private sources: ISource[] = [];
  private selectedIndex = -1;
  private cleanupTextTracks: HTMLTrackElement[] = [];
  private manualTextTracks: HTMLTrackElement[] = [];

  // don't auto play next source if user manually selected a source
  private manuallySelected = false;

  // returns whether playback is currently intended (autostart or already playing).
  // used to avoid auto-starting playback during source resolution/failover.
  private shouldAutoplay: () => boolean = () => false;

  constructor(player: VideoJsPlayer) {
    super(player);

    this.captions = new CaptionsToggle(player);
    this.handy = new HandyMenu(player);
    this.settings = new PlayerSettingsMenu(
      player,
      this.captions,
      () => ({
        sources: this.sources,
        selected: this.sources[this.selectedIndex],
      }),
      (source) => this.selectSource(source)
    );

    player.on("ready", () => {
      const { controlBar } = player;
      const fullscreenToggle = controlBar.getChild("fullscreenToggle")!.el();
      const audioTrackButton = controlBar.getChild("audioTrackButton")?.el();
      controlBar.addChild(this.captions);
      controlBar
        .el()
        .insertBefore(this.captions.el(), audioTrackButton ?? fullscreenToggle);
      controlBar.addChild(this.handy);
      controlBar.el().insertBefore(this.handy.el(), this.captions.el());
      controlBar.addChild(this.settings);
      controlBar.el().insertBefore(this.settings.el(), fullscreenToggle);
    });

    player.on("loadedmetadata", () => {
      if (!player.videoWidth() && !player.videoHeight()) {
        // Occurs during preload when videos with supported audio/unsupported video are preloaded.
        // Treat this as a decoding error and try the next source without playing.
        // However on Safari we get an media event when m3u8 or mpd is loaded which needs to be ignored.
        if (player.error() !== null) return;

        const currentSrc = player.currentSrc();
        if (currentSrc === null) return;

        if (currentSrc.includes(".m3u8") || currentSrc.includes(".mpd")) {
          if (this.shouldAutoplay()) {
            player.play();
          }
        } else {
          player.error(MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED);
          return;
        }
      }
    });

    player.on("error", () => {
      const error = player.error();
      if (!error) return;

      // Only try next source if media was unsupported
      if (
        error.code !== MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED &&
        error.code !== MediaError.MEDIA_ERR_DECODE
      )
        return;

      const currentSource = player.currentSource() as ISource;
      console.log(`Source '${currentSource.label}' is unsupported`);

      // mark current source as errored
      currentSource.errored = true;
      const source = this.sources.find(
        (source) => source.src === currentSource.src
      );
      if (source) source.errored = true;

      // don't auto play next source if user manually selected a source
      if (this.manuallySelected) {
        return;
      }

      // TODO - make auto play next source configurable
      // try the next source in the list
      if (
        this.selectedIndex !== -1 &&
        this.selectedIndex + 1 < this.sources.length
      ) {
        this.selectedIndex += 1;
        const newSource = this.sources[this.selectedIndex];
        console.log(`Trying next source in playlist: '${newSource.label}'`);

        const currentTime = player.currentTime();
        player.src(newSource);
        player.load();
        player.one("canplay", () => {
          player.currentTime(currentTime);
        });
        if (this.shouldAutoplay()) {
          player.play();
        }
      } else {
        console.log("No more sources in playlist");
      }
    });
  }

  private selectSource(source: ISource) {
    const index = this.sources.indexOf(source);
    if (index === -1 || index === this.selectedIndex) return;

    this.selectedIndex = index;
    this.manuallySelected = true;

    const { player } = this;
    const currentTime = player.currentTime();
    const paused = player.paused();
    player.src(source);
    player.one("canplay", () => {
      if (paused) {
        player.pause();
      }
      player.currentTime(currentTime);
    });
    player.play();
  }

  setSources(sources: ISource[]) {
    this.captions.reset();
    const cleanupTracks = this.cleanupTextTracks.splice(0);
    for (const track of cleanupTracks) {
      this.player.removeRemoteTextTrack(track);
    }

    if (sources.length !== 0) {
      this.selectedIndex = 0;
    } else {
      this.selectedIndex = -1;
    }

    this.sources = sources;
    this.settings.unpressButton();
    this.settings.update();
    this.player.src(sources[0]);
  }

  setShouldAutoplay(fn: () => boolean) {
    this.shouldAutoplay = fn;
  }

  get textTracks(): HTMLTrackElement[] {
    return [...this.cleanupTextTracks, ...this.manualTextTracks];
  }

  addTextTrack(options: videojs.TextTrackOptions, manualCleanup: boolean) {
    const track = this.player.addRemoteTextTrack(options, true);
    if (manualCleanup) {
      this.manualTextTracks.push(track);
    } else {
      this.cleanupTextTracks.push(track);
    }
    return track;
  }

  removeTextTrack(track: HTMLTrackElement) {
    this.player.removeRemoteTextTrack(track);
    let index = this.manualTextTracks.indexOf(track);
    if (index !== -1) {
      this.manualTextTracks.splice(index, 1);
    }
    index = this.cleanupTextTracks.indexOf(track);
    if (index !== -1) {
      this.cleanupTextTracks.splice(index, 1);
    }
  }
}

// Register the plugin with video.js.
videojs.registerPlugin("sourceSelector", SourceSelectorPlugin);

declare module "video.js" {
  interface VideoJsPlayer {
    sourceSelector: () => SourceSelectorPlugin;
  }
  interface VideoJsPlayerPluginOptions {
    sourceSelector?: object;
  }
}

export default SourceSelectorPlugin;
