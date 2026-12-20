import React, {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useConfigurationContext } from "../Config";
import { useLocalForage } from "../LocalForage";
import { Interactive as InteractiveAPI } from "./interactive";
import InteractiveUtils, {
  IInteractiveClient,
  IInteractiveClientProvider,
} from "./utils";

export enum ConnectionState {
  Missing,
  Disconnected,
  Error,
  Connecting,
  Syncing,
  Uploading,
  Ready,
}

export function connectionStateLabel(s: ConnectionState) {
  const prefix = "handy_connection_status";
  switch (s) {
    case ConnectionState.Missing:
      return `${prefix}.missing`;
    case ConnectionState.Connecting:
      return `${prefix}.connecting`;
    case ConnectionState.Disconnected:
      return `${prefix}.disconnected`;
    case ConnectionState.Error:
      return `${prefix}.error`;
    case ConnectionState.Syncing:
      return `${prefix}.syncing`;
    case ConnectionState.Uploading:
      return `${prefix}.uploading`;
    case ConnectionState.Ready:
      return `${prefix}.ready`;
  }
}

export interface IState {
  interactive: IInteractiveClient;
  state: ConnectionState;
  serverOffset: number;
  initialised: boolean;
  currentScript?: string;
  error?: string;
  // when true, no playback commands are sent to the device
  devicePaused: boolean;
  setDevicePaused: (paused: boolean) => void;
  initialise: () => Promise<void>;
  uploadScript: (funscriptPath: string) => Promise<void>;
  resync: (funscriptPath: string) => Promise<void>;
  sync: () => Promise<void>;
}

export const InteractiveContext = React.createContext<IState>({
  interactive: new InteractiveAPI("", 0),
  state: ConnectionState.Missing,
  serverOffset: 0,
  initialised: false,
  devicePaused: false,
  setDevicePaused: () => {},
  initialise: () => {
    return Promise.resolve();
  },
  uploadScript: () => {
    return Promise.resolve();
  },
  resync: () => Promise.resolve(),
  sync: () => {
    return Promise.resolve();
  },
});

const LOCAL_FORAGE_KEY = "interactive";
const TIME_BETWEEN_SYNCS = 60 * 60 * 1000; // 1 hour

interface IInteractiveState {
  serverOffset: number;
  lastSyncTime: number;
}

export const defaultInteractiveClientProvider: IInteractiveClientProvider = ({
  handyKey,
  scriptOffset,
}): IInteractiveClient => {
  return new InteractiveAPI(handyKey, scriptOffset);
};

export const InteractiveProvider: React.FC<
  React.PropsWithChildren<unknown>
> = ({ children }) => {
  const [{ data: config }, setConfig] = useLocalForage<IInteractiveState>(
    LOCAL_FORAGE_KEY,
    { serverOffset: 0, lastSyncTime: 0 }
  );

  const { configuration: stashConfig } = useConfigurationContext();

  const [state, setState] = useState<ConnectionState>(ConnectionState.Missing);
  const [handyKey, setHandyKey] = useState<string | undefined>(undefined);
  const [currentScript, setCurrentScript] = useState<string | undefined>(
    undefined
  );
  const [scriptOffset, setScriptOffset] = useState<number>(0);
  const [useStashHostedFunscript, setUseStashHostedFunscript] =
    useState<boolean>(false);

  const resolveInteractiveClient = useCallback(() => {
    const interactiveClientProvider =
      InteractiveUtils.interactiveClientProvider ??
      defaultInteractiveClientProvider;

    return interactiveClientProvider({
      handyKey: "",
      scriptOffset: 0,
      defaultClientProvider: defaultInteractiveClientProvider,
      stashConfig,
    });
  }, [stashConfig]);

  // fetch client provider from PluginApi if not found use default provider
  const [interactive] = useState(resolveInteractiveClient);

  const [initialised, setInitialised] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [devicePaused, setDevicePaused] = useState(false);

  const pendingOperation = useRef(Promise.resolve());
  const loadedScript = useRef<string>();

  const runOperation = useCallback((operation: () => Promise<void>) => {
    // Keep connection checks and script setup from racing each other.
    const pending = pendingOperation.current.then(async () => {
      try {
        await operation();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setState(ConnectionState.Error);
      }
    });
    pendingOperation.current = pending;
    return pending;
  }, []);

  const syncClock = useCallback(async () => {
    setState(ConnectionState.Syncing);
    const offset = await interactive.sync();
    await interactive.configure({ estimatedServerTimeOffset: offset });
    setConfig({ serverOffset: offset, lastSyncTime: Date.now() });
  }, [interactive, setConfig]);

  const connect = useCallback(
    async (forceSync: boolean) => {
      setInitialised(false);
      loadedScript.current = undefined;
      setCurrentScript(undefined);
      setError(undefined);
      setState(ConnectionState.Connecting);
      await interactive.connect();

      if (
        forceSync ||
        !config?.lastSyncTime ||
        Date.now() - config.lastSyncTime > TIME_BETWEEN_SYNCS
      ) {
        await syncClock();
      } else {
        await interactive.configure({
          estimatedServerTimeOffset: config.serverOffset,
        });
      }
    },
    [config, interactive, syncClock]
  );

  const initialiseDevice = useCallback(async () => {
    await connect(false);
    setState(ConnectionState.Ready);
    setInitialised(true);
  }, [connect]);

  const initialise = useCallback(
    () =>
      runOperation(async () => {
        if (interactive.handyKey) await initialiseDevice();
      }),
    [initialiseDevice, interactive, runOperation]
  );

  useEffect(() => {
    if (!stashConfig) {
      return;
    }

    setHandyKey(stashConfig.interface.handyKey ?? undefined);
    setScriptOffset(stashConfig.interface.funscriptOffset ?? 0);
    setUseStashHostedFunscript(
      stashConfig.interface.useStashHostedFunscript ?? false
    );
  }, [stashConfig]);

  useEffect(() => {
    if (!config) {
      return;
    }

    runOperation(async () => {
      const oldKey = interactive.handyKey;
      await interactive.configure({
        connectionKey: handyKey ?? "",
        offset: scriptOffset,
        useStashHostedFunscript,
      });
      if (oldKey === interactive.handyKey) return;

      if (interactive.handyKey) {
        await initialiseDevice();
      } else {
        setInitialised(false);
        setError(undefined);
        loadedScript.current = undefined;
        setCurrentScript(undefined);
        setState(ConnectionState.Missing);
      }
    });
  }, [
    handyKey,
    scriptOffset,
    useStashHostedFunscript,
    config,
    interactive,
    initialiseDevice,
    runOperation,
  ]);

  const loadScript = useCallback(
    async (funscriptPath: string) => {
      setError(undefined);
      setState(ConnectionState.Uploading);
      loadedScript.current = undefined;
      setCurrentScript(undefined);
      await interactive.pause();
      await interactive.uploadScript(
        funscriptPath,
        stashConfig?.general?.apiKey
      );
      loadedScript.current = funscriptPath;
      setCurrentScript(funscriptPath);
      setState(ConnectionState.Ready);
    },
    [interactive, stashConfig?.general?.apiKey]
  );

  const uploadScript = useCallback(
    (funscriptPath: string) =>
      runOperation(async () => {
        if (
          !interactive.handyKey ||
          !funscriptPath ||
          funscriptPath === loadedScript.current
        ) {
          return;
        }
        await loadScript(funscriptPath);
      }),
    [interactive, loadScript, runOperation]
  );

  const resync = useCallback(
    (funscriptPath: string) =>
      runOperation(async () => {
        if (!interactive.handyKey || !funscriptPath) return;

        setState(ConnectionState.Connecting);
        if (interactive.playing) {
          // A powered-off device may no longer accept the stop command.
          await interactive.pause().catch(() => {});
        }
        await connect(true);
        await loadScript(funscriptPath);
        setInitialised(true);
      }),
    [connect, interactive, loadScript, runOperation]
  );

  const sync = useCallback(
    () =>
      runOperation(async () => {
        if (!interactive.handyKey || !initialised) return;
        setError(undefined);
        await syncClock();
        setState(ConnectionState.Ready);
      }),
    [interactive, initialised, runOperation, syncClock]
  );

  return (
    <InteractiveContext.Provider
      value={{
        interactive,
        state,
        error,
        currentScript,
        serverOffset: config?.serverOffset ?? 0,
        initialised,
        devicePaused,
        setDevicePaused,
        initialise,
        uploadScript,
        resync,
        sync,
      }}
    >
      {children}
    </InteractiveContext.Provider>
  );
};

export const useInteractive = () => {
  return useContext(InteractiveContext);
};
export default InteractiveProvider;
