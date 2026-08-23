import { useCallback, useEffect, useRef, useState } from "react";

type SpeechRecognitionResultEventLike = {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
};

type SpeechRecognitionErrorEventLike = {
  error?: string;
};
type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: SpeechRecognitionResultEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
};

function getRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  return (w["SpeechRecognition"] ?? w["webkitSpeechRecognition"] ?? null) as
    (new () => SpeechRecognitionLike) | null;
}

export type SpeechErrorKind = "unsupported" | "not-allowed" | "generic";

export function useSpeechRecognition(options: {
  lang?: string;
  onTranscript: (text: string, isFinal: boolean) => void;
  onError: (kind: SpeechErrorKind) => void;
  onDone?: (finalText: string) => void;
}) {
  const { lang = "pt-BR", onTranscript, onError, onDone } = options;
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const finalRef = useRef("");
  const cbRef = useRef({ onTranscript, onError, onDone });
  cbRef.current = { onTranscript, onError, onDone };

  useEffect(() => {
    setSupported(getRecognitionCtor() !== null);
    return () => {
      recognitionRef.current?.abort();
      recognitionRef.current = null;
    };
  }, []);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  const start = useCallback(() => {
    const Ctor = getRecognitionCtor();
    if (!Ctor) {
      cbRef.current.onError("unsupported");
      return;
    }
    if (recognitionRef.current) return;

    const recognition = new Ctor();
    recognition.lang = lang;
    recognition.continuous = false;
    recognition.interimResults = true;
    finalRef.current = "";

    recognition.onstart = () => setListening(true);
    recognition.onresult = (event: SpeechRecognitionResultEventLike) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (!result) continue;
        if (result.isFinal) finalRef.current += result[0].transcript;
        else interim += result[0].transcript;
      }
      cbRef.current.onTranscript((finalRef.current + interim).trim(), false);
    };
    recognition.onerror = (event: SpeechRecognitionErrorEventLike) => {
      const code = event?.error;
      if (code === "aborted" || code === "no-speech") return;
      cbRef.current.onError(
        code === "not-allowed" || code === "service-not-allowed" ? "not-allowed" : "generic",
      );
    };
    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
      const text = finalRef.current.trim();
      if (text) {
        cbRef.current.onTranscript(text, true);
        cbRef.current.onDone?.(text);
      }
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setListening(false);
      cbRef.current.onError("generic");
    }
  }, [lang]);

  const toggle = useCallback(() => {
    if (listening) stop();
    else start();
  }, [listening, start, stop]);

  return { supported, listening, start, stop, toggle };
}
