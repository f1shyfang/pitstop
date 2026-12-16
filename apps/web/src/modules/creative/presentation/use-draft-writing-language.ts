"use client";

import { useEffect, useRef, useState } from "react";
import {
  type WritingLanguage,
  workspaceWritingLanguage,
} from "@/modules/creative/domain/writing-language";

type ScopedApi = {
  request<T>(path: string, init?: RequestInit): Promise<T>;
  isCurrent(): boolean;
};

export function useDraftWritingLanguage(api: ScopedApi, enabled: boolean) {
  const [choice, setChoice] = useState<"workspace" | WritingLanguage>(
    "workspace",
  );
  const [preference, setPreference] = useState<{
    name: string;
    version: number;
    language: WritingLanguage | null;
  } | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const readSequence = useRef(0);
  const [review, setReview] = useState<"reload" | "confirm" | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const valid = () =>
      active && readSequence.current === reload && api.isCurrent();
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setPreference(null);
    void api
      .request<{ workspace: { language: string; version: number } }>(
        "/api/identity/workspaces/:workspaceId/preferences",
        { signal: controller.signal },
      )
      .then(({ workspace }) => {
        if (!valid()) return;
        if (
          !Number.isInteger(workspace.version) ||
          workspace.version < 1 ||
          workspace.version > 2147483647 ||
          typeof workspace.language !== "string"
        )
          throw Error("Workspace writing language is unavailable.");
        setPreference({
          name: workspace.language,
          version: workspace.version,
          language: workspaceWritingLanguage(workspace.language),
        });
        setReview((current) => (current === "reload" ? "confirm" : current));
      })
      .catch((failure: unknown) => {
        if (valid())
          setError(
            failure instanceof Error
              ? failure.message
              : "Workspace writing language is unavailable.",
          );
      })
      .finally(() => {
        if (valid()) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [api, enabled, reload]);
  const language =
    choice === "workspace" ? (preference?.language ?? null) : choice;
  return {
    choice,
    preference,
    loading,
    error,
    review,
    language,
    ready:
      !enabled ||
      choice !== "workspace" ||
      Boolean(language && !loading && !error && !review),
    choose(value: string) {
      if (
        value === "workspace" ||
        value === "en" ||
        value === "es" ||
        value === "fr" ||
        value === "de"
      )
        setChoice(value);
    },
    reload() {
      readSequence.current++;
      setLoading(true);
      setReload(readSequence.current);
    },
    rejectDefault() {
      setReview("reload");
    },
    confirm() {
      setReview(null);
    },
    payload: !enabled
      ? {}
      : choice === "workspace"
        ? { languagePreference: { version: preference?.version, language } }
        : { language },
  };
}
