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

export type RejectedDefault = { version: number; name: string };

export function useDraftWritingLanguage(
  api: ScopedApi,
  enabled: boolean,
  restored?: { language: string; rejectedDefault?: RejectedDefault | null },
) {
  const [choice, setChoice] = useState<"workspace" | WritingLanguage>(() => {
    const saved = restored?.language;
    return saved === "en" || saved === "es" || saved === "fr" || saved === "de"
      ? saved
      : "workspace";
  });
  const [preference, setPreference] = useState<{
    name: string;
    version: number;
    language: WritingLanguage | null;
  } | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const readSequence = useRef(0);
  // Recovery may refetch a preference, but it cannot approve a replacement
  // or forget the server's rejection of the submitted version.
  const rejected = useRef<RejectedDefault | null>(
    restored?.rejectedDefault ?? null,
  );
  const [review, setReview] = useState<"reload" | "confirm" | null>(
    restored?.rejectedDefault ? "reload" : null,
  );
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
        const stale = rejected.current;
        if (stale) {
          if (
            workspace.version < stale.version ||
            (workspace.version === stale.version &&
              workspace.language === stale.name)
          ) {
            setError(
              "The workspace still returned an outdated writing language. Reload to retry.",
            );
            setReview("reload");
          } else {
            setReview("confirm");
          }
        }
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
    rejectedDefault: () => rejected.current,
    rejectDefault() {
      // This closure holds the submitted default. An in-flight prompt edit
      // or explicit override must not make that rejected version reusable.
      if (!preference || choice !== "workspace") return;
      rejected.current = { version: preference.version, name: preference.name };
      setReview("reload");
    },
    confirm() {
      if (
        choice !== "workspace" ||
        review !== "confirm" ||
        loading ||
        error ||
        !preference?.language
      )
        return;
      rejected.current = null;
      setReview(null);
    },
    payload: !enabled
      ? {}
      : choice === "workspace"
        ? { languagePreference: { version: preference?.version, language } }
        : { language: choice },
  };
}
