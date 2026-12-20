import videojs, { VideoJsPlayer } from "video.js";
import type { ISource } from "./source-selector";

export class CaptionsToggle extends videojs.getComponent("Button") {
  private lastTrack?: TextTrack;

  constructor(player: VideoJsPlayer) {
    super(player);
    this.controlText("Captions");

    const tracks = player.textTracks();
    const trackEvents = ["addtrack", "removetrack", "change"];
    const update = () => this.updateState();
    for (const event of trackEvents) {
      tracks.addEventListener(event, update);
    }
    this.on(player, "loadstart", update);
    this.on("dispose", () => {
      for (const event of trackEvents) {
        tracks.removeEventListener(event, update);
      }
    });
    this.updateState();
  }

  buildCSSClass() {
    return `vjs-subs-caps-button vjs-captions-toggle ${super.buildCSSClass()}`;
  }

  get tracks() {
    return Array.from(this.player().textTracks()).filter(
      (track) => track.kind === "captions" || track.kind === "subtitles"
    );
  }

  get activeTrack() {
    return this.tracks.find((track) => track.mode === "showing");
  }

  private updateState() {
    const active = this.activeTrack;
    if (active) this.lastTrack = active;
    this.el().setAttribute("aria-pressed", active ? "true" : "false");
    if (this.tracks.length) this.show();
    else this.hide();
  }

  selectTrack(track?: TextTrack) {
    for (const candidate of this.tracks) {
      const mode = candidate === track ? "showing" : "disabled";
      if (candidate.mode !== mode) candidate.mode = mode;
    }

    // Video.js restores this preference when switching playback sources.
    this.player().getCache().selectedLanguage = track
      ? { enabled: true, language: track.language, kind: track.kind }
      : { enabled: false };
    this.updateState();
  }

  reset() {
    this.selectTrack();
    this.lastTrack = undefined;
  }

  handleClick() {
    const tracks = this.tracks;
    if (!tracks.length) return;
    const active = tracks.find((track) => track.mode === "showing");
    if (active) {
      this.lastTrack = active;
      this.selectTrack();
      return;
    }

    const language = navigator.language.toLowerCase().split(/[-_]/)[0];
    const preferred = tracks.find(
      (track) => track.language.toLowerCase().split(/[-_]/)[0] === language
    );
    this.selectTrack(
      this.lastTrack && tracks.includes(this.lastTrack)
        ? this.lastTrack
        : (preferred ?? tracks[0])
    );
  }
}

class SettingsMenuItem extends videojs.getComponent("MenuItem") {
  constructor(
    player: VideoJsPlayer,
    options: videojs.MenuItemOptions,
    private action: (event: videojs.EventTarget.Event) => void
  ) {
    super(player, options);
  }

  handleClick(event: videojs.EventTarget.Event) {
    super.handleClick(event);
    this.action(event);
  }
}

type SettingsPage = "sources" | "captions";

interface InteractiveDeviceControl {
  paused: boolean;
  toggle: () => void;
}

export class PlayerSettingsMenu extends videojs.getComponent("MenuButton") {
  private page?: SettingsPage;
  private interactiveDevice?: InteractiveDeviceControl;

  constructor(
    player: VideoJsPlayer,
    private captions: CaptionsToggle,
    private getSources: () => { sources: ISource[]; selected?: ISource },
    private selectSource: (source: ISource) => void
  ) {
    super(player);
    this.controlText("Settings");
  }

  buildWrapperCSSClass() {
    return `vjs-player-settings ${super.buildWrapperCSSClass()}`;
  }

  pressButton() {
    this.update();
    super.pressButton();
  }

  unpressButton() {
    super.unpressButton();
    this.page = undefined;
  }

  setInteractiveDevice(device?: InteractiveDeviceControl) {
    this.interactiveDevice = device;
  }

  private navigationItem(label: string, page?: SettingsPage) {
    const item = new SettingsMenuItem(this.player(), { label }, (event) => {
      // The standard menu handler closes the menu when a choice is made.
      event.stopImmediatePropagation();
      this.focus();
      this.page = page;
      this.pressButton();
    });
    item.addClass(page ? "vjs-settings-submenu" : "vjs-settings-back");
    if (page) item.el().setAttribute("aria-haspopup", "menu");
    return item;
  }

  createItems() {
    // Video.js calls createItems from its constructor before our options are set.
    if (!this.getSources) return [];
    const player = this.player();
    const { sources, selected } = this.getSources();
    if (this.page === "sources") {
      const items = sources.map((source) => {
        const item = new SettingsMenuItem(
          player,
          {
            label: source.label || source.type,
            selectable: true,
            selected: source === selected,
          },
          () => this.selectSource(source)
        );
        if (source.errored) item.addClass("vjs-source-menu-item-error");
        return item;
      });
      return [this.navigationItem("Back"), ...items];
    }

    if (this.page === "captions") {
      const active = this.captions.activeTrack;
      const items = [
        this.navigationItem("Back"),
        new SettingsMenuItem(
          player,
          { label: "Off", selectable: true, selected: !active },
          () => this.captions.selectTrack()
        ),
        ...this.captions.tracks.map(
          (track) =>
            new SettingsMenuItem(
              player,
              {
                label: track.label || track.language || "Captions",
                selectable: true,
                selected: track === active,
              },
              () => this.captions.selectTrack(track)
            )
        ),
      ];

      const appearance = player.getChild("textTrackSettings") as
        | videojs.TextTrackSettings
        | undefined;
      if (
        appearance &&
        !player.getChild("textTrackDisplay")?.hasClass("vjs-hidden")
      ) {
        items.push(
          new SettingsMenuItem(
            player,
            { label: "Caption settings" },
            (event) => {
              event.stopImmediatePropagation();
              this.unpressButton();
              this.focus();
              appearance.one("modalclose", () => this.focus());
              appearance.open();
            }
          )
        );
      }
      return items;
    }

    const items = [];
    if (sources.length)
      items.push(this.navigationItem("Video source", "sources"));
    if (this.captions.tracks.length) {
      items.push(this.navigationItem("Captions", "captions"));
    }

    if (this.interactiveDevice) {
      items.push(
        new SettingsMenuItem(
          player,
          {
            label: this.interactiveDevice.paused
              ? "Resume interactive device"
              : "Pause interactive device",
          },
          () => this.interactiveDevice?.toggle()
        )
      );
    }

    // Keep the installed plugin in charge of audio processing and persistence.
    const leveler = player.controlBar
      .el()
      .querySelector<HTMLButtonElement>(".volume-leveler-button");
    if (leveler) {
      const isOn = () => leveler.classList.contains("volume-leveler-on");
      const item = new SettingsMenuItem(
        player,
        {
          label: "Volume leveling",
          multiSelectable: true,
          selectable: true,
          selected: isOn(),
        },
        (event) => {
          event.stopImmediatePropagation();
          leveler.click();
          item.selected(isOn());
        }
      );
      items.push(item);
    }
    return items;
  }
}
