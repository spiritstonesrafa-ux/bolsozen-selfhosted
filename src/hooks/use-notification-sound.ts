import { createContext, useContext } from "react";

export const SoundContext = createContext<{
  enabled: boolean;
  setEnabled: (value: boolean) => void;
  notify: () => void;
  preview: () => Promise<boolean>;
  saved: boolean;
} | null>(null);

export function useNotificationSound() {
  const context = useContext(SoundContext);
  if (!context) throw new Error("NotificationSoundProvider ausente.");
  return context;
}
