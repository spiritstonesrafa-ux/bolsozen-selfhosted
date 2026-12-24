import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { SoundContext, useNotificationSound } from "@/hooks/use-notification-sound";
import { Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

const soundUrl = "/sounds/caixa-registradora.mp3";
function readPreference(key: string) {
  try {
    return localStorage.getItem(key) === "on";
  } catch {
    return false;
  }
}

export function NotificationSoundProvider({
  userId,
  children,
}: {
  userId: string;
  children: ReactNode;
}) {
  const key = "bolsozen:register-sound:" + userId;
  const [enabled, change] = useState(() => readPreference(key));
  const [saved, setSaved] = useState(true);
  const audio = useRef<HTMLAudioElement | null>(null);
  const active = useRef(false);

  const preview = useCallback(async (restart = true) => {
    if (document.visibilityState !== "visible") return false;
    try {
      const player = (audio.current ??= new Audio(soundUrl));
      if (!restart && !player.paused) return false;
      player.currentTime = 0;
      await player.play();
      return true;
    } catch {
      // Autoplay restrictions and audio errors must never affect a transaction.
      return false;
    }
  }, []);

  function setEnabled(value: boolean) {
    change(value);
    try {
      if (value) localStorage.setItem(key, "on");
      else localStorage.removeItem(key);
      setSaved(true);
    } catch {
      setSaved(false);
    }
  }

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === key || event.key === null) change(readPreference(key));
    }
    function stopIfHidden() {
      if (document.hidden) audio.current?.pause();
    }
    document.addEventListener("visibilitychange", stopIfHidden);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("storage", sync);
      document.removeEventListener("visibilitychange", stopIfHidden);
      audio.current?.pause();
    };
  }, [key]);

  useEffect(() => {
    active.current = enabled;
    const worker = navigator.serviceWorker;
    function receive(event: MessageEvent) {
      const port = event.ports[0];
      if (!port || event.origin !== location.origin || event.data?.type !== "bolsozen:push-sound")
        return;
      if (
        !enabled ||
        !document.hasFocus() ||
        !Number.isFinite(event.data.deadline) ||
        Date.now() >= event.data.deadline
      ) {
        port.postMessage(false);
        return;
      }
      const timer = window.setTimeout(
        () => audio.current?.pause(),
        event.data.deadline - Date.now(),
      );
      void preview(false).then((played) => {
        clearTimeout(timer);
        port.postMessage(played);
      });
    }
    worker?.addEventListener("message", receive);
    return () => {
      active.current = false;
      worker?.removeEventListener("message", receive);
      if (enabled) audio.current?.pause();
    };
  }, [enabled, preview]);

  const notify = useCallback(() => {
    if (active.current) void preview(false);
  }, [preview]);
  return (
    <SoundContext.Provider value={{ enabled, setEnabled, notify, preview, saved }}>
      {children}
    </SoundContext.Provider>
  );
}

export function NotificationSoundSetting() {
  const { enabled, setEnabled, preview, saved } = useNotificationSound();
  const [failed, setFailed] = useState(false);
  async function listen() {
    setFailed(!(await preview()));
  }
  return (
    <div className="mt-5 border-t border-border pt-4">
      <div className="flex items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-secondary text-primary">
          <Volume2 className="h-5 w-5" aria-hidden />
        </span>
        <label htmlFor="register-sound" className="flex-1 text-sm font-semibold">
          Som de caixa registradora
        </label>
        <Switch
          id="register-sound"
          checked={enabled}
          aria-describedby="register-sound-help"
          onCheckedChange={(value) => {
            setEnabled(value);
            setFailed(false);
            if (value) void listen();
          }}
        />
      </div>
      <p id="register-sound-help" className="mt-2 text-xs leading-relaxed text-muted-foreground">
        Toca ao confirmar movimentações e receber notificações com o app em primeiro plano. Em
        segundo plano, o som depende do dispositivo.
      </p>
      <Button
        type="button"
        variant="outline"
        className="mt-3 h-11 w-full rounded-full text-sm font-bold"
        onClick={listen}
      >
        Ouvir exemplo
      </Button>
      <div role="status" className="text-xs text-muted-foreground">
        {failed && (
          <p className="mt-2">
            Não foi possível tocar agora. Verifique se o navegador permite áudio.
          </p>
        )}
        {!saved && (
          <p className="mt-2">
            O navegador bloqueou o armazenamento. Esta escolha vale apenas nesta sessão.
          </p>
        )}
      </div>
    </div>
  );
}
