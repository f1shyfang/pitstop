"use client";

import Image from "next/image";
import Link from "next/link";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { formats, initialPosts } from "./data";

export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const paths: Record<string, ReactNode> = {
    home: (
      <>
        <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-8H9v8H4a1 1 0 0 1-1-1Z" />
      </>
    ),
    target: (
      <>
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="5.5" />
        <circle cx="12" cy="12" r="2" />
      </>
    ),
    spark: (
      <>
        <path d="m10 3 1.8 6.2L18 11l-6.2 1.8L10 19l-1.8-6.2L2 11l6.2-1.8L10 3ZM19 2v6M16 5h6M20 16v5M17.5 18.5h5" />
      </>
    ),
    radar: (
      <>
        <circle cx="12" cy="12" r="9" strokeDasharray="20 4 5 4" />
        <circle cx="12" cy="12" r="5.5" />
        <circle cx="12" cy="12" r="1.5" />
        <path d="m12 12 8-9" />
      </>
    ),
    chart: <path d="M5 21v-7M12 21V3M19 21V8" />,
    chevron: <path d="m8 5 7 7-7 7" />,
    down: <path d="m5 9 7 7 7-7" />,
    up: <path d="m5 15 7-7 7 7" />,
    plus: <path d="M12 5v14M5 12h14" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    sun: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 1v2M12 21v2M1 12h2M21 12h2M4 4l2 2M18 18l2 2M4 20l2-2M18 6l2-2" />
      </>
    ),
    moon: <path d="M21 13a9 9 0 1 1-10-10 7 7 0 0 0 10 10Z" />,
    clip: <path d="m9 17 8-8a3 3 0 0 0-4-4L5 13a5 5 0 0 0 7 7l8-8M8 14l7-7" />,
    send: <path d="M12 20V4m-7 7 7-7 7 7" />,
    check: <path d="m5 12 4 4L19 6" />,
    settings: (
      <>
        <path d="m9 3-1 3-3 1-2 3 2 3v4l3 1 2 3h4l2-3 3-1v-4l2-3-2-3-3-1-1-3Z" />
        <circle cx="12" cy="12" r="3" />
      </>
    ),
    search: (
      <>
        <circle cx="10" cy="10" r="6" />
        <path d="m15 15 6 6" />
      </>
    ),
    grid: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
        <rect x="14" y="14" width="7" height="7" rx="1" />
      </>
    ),
    clock: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 6v6l4 2" />
      </>
    ),
    remix: (
      <path d="M3 7h14l-4-4m4 4-4 4M21 17H7l4 4m-4-4 4-4M3 7v10M21 7v10" />
    ),
    trend: <path d="m3 18 6-6 4 3 8-10M15 5h6v6" />,
    menu: <path d="M4 6h16M4 12h16M4 18h16" />,
    play: <path d="m8 4 12 8-12 8Z" />,
    download: (
      <>
        <path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4" />
      </>
    ),
    user: (
      <>
        <circle cx="12" cy="7" r="4" />
        <path d="M4 21v-3a8 8 0 0 1 16 0v3" />
      </>
    ),
    info: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v6M12 7h.01" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] || paths.info}
    </svg>
  );
}
export function GuidoAvatar({ size = 28 }: { size?: number }) {
  return (
    <Image
      src="/guido-avatar.webp"
      alt=""
      width={size}
      height={size}
      style={{ borderRadius: "50%", objectFit: "cover", flexShrink: 0 }}
    />
  );
}
export function Logo() {
  return (
    <svg
      width="44"
      height="27"
      viewBox="0 0 88 44"
      fill="currentColor"
      aria-label="Pitstop"
      role="img"
    >
      <path
        fillRule="evenodd"
        d="M20 5h54l10 10-14 15H30l-6 11H8ZM37 14l-4 7h31l7-7Z"
      />
    </svg>
  );
}
const digits: Record<string, string[]> = {
  "0": ["01110", "11011", "11011", "11011", "11011", "11011", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "10000", "11110", "00001", "00001", "11110"],
  "6": ["01110", "10000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  $: ["00100", "01111", "10100", "01110", "00101", "11110", "00100"],
  ",": ["00000", "00000", "00000", "00000", "00100", "00100", "01000"],
};
export function DotText({
  text,
  height = 24,
  className = "",
}: {
  text: string;
  height?: number;
  className?: string;
}) {
  return (
    <svg
      className={`dot-text ${className}`}
      role="img"
      aria-label={text}
      height={height}
      viewBox={`0 0 ${text.length * 12} 14`}
      width={(text.length * 12 * height) / 14}
    >
      {text
        .split("")
        .flatMap((c, i) =>
          (digits[c] || []).flatMap((row, y) =>
            row
              .split("")
              .map((v, x) =>
                v === "1" ? (
                  <circle
                    key={`dot-${(i * 12 + x * 2 + 1).toString()}-${(y * 2 + 1).toString()}`}
                    cx={i * 12 + x * 2 + 1}
                    cy={y * 2 + 1}
                    r=".8"
                    fill="currentColor"
                  />
                ) : null,
              ),
          ),
        )}
    </svg>
  );
}
export function Button({
  children,
  href,
  onClick,
  className = "",
  disabled = false,
  type = "button",
  title,
}: {
  children: ReactNode;
  href?: string;
  onClick?: () => void;
  className?: string;
  disabled?: boolean;
  type?: "button" | "submit";
  title?: string;
}) {
  return href ? (
    <Link href={href} className={`button ${className}`} onClick={onClick}>
      {children}
    </Link>
  ) : (
    <button
      type={type}
      onClick={onClick}
      className={`button ${className}`}
      disabled={disabled}
      title={title}
    >
      {children}
    </button>
  );
}
export function Tabs({
  items,
  current,
}: {
  items: [string, string][];
  current: string;
}) {
  return (
    <nav className="tabs" aria-label="Page tabs">
      {items.map(([label, href]) => (
        <Link
          className={current === href ? "selected" : ""}
          key={href}
          href={href}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
export function Pills({
  items,
  value,
  onChange,
}: {
  items: string[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="pills">
      {items.map((item) => (
        <button
          type="button"
          key={item}
          aria-pressed={item === value}
          className={`button pill ${item === value ? "dark" : ""}`}
          onClick={() => onChange(item)}
        >
          {item}
        </button>
      ))}
    </div>
  );
}
export function Toggle({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <button
      className={`switch ${value ? "on" : ""}`}
      role="switch"
      aria-checked={value}
      aria-label={label}
      onClick={() => onChange(!value)}
      type="button"
    >
      <span />
    </button>
  );
}
export function useStored<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(initial);
  const [readyKey, setReadyKey] = useState("");
  const initialRef = useRef(initial);
  const previous = useRef(initial);
  initialRef.current = initial;
  useEffect(() => {
    let restored = initialRef.current;
    try {
      const saved = localStorage.getItem(`fastlane:${key}`);
      if (saved !== null) {
        const parsed: unknown = JSON.parse(saved);
        if (parsed !== null && typeof parsed === typeof restored)
          restored = parsed as T;
      }
    } catch {
      // The device may temporarily deny access to storage.
    }
    previous.current = restored;
    setValue(restored);
    setReadyKey(key);
  }, [key]);
  useEffect(() => {
    // A failed read must not replace a saved preference with the fallback.
    if (readyKey !== key || Object.is(previous.current, value)) return;
    previous.current = value;
    try {
      localStorage.setItem(`fastlane:${key}`, JSON.stringify(value));
    } catch {
      // Keep the change in memory when the device cannot persist it.
    }
  }, [value, key, readyKey]);
  return [value, setValue] as const;
}
export function Modal({
  title,
  children,
  onClose,
  wide = false,
  drawer = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  drawer?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const firstControl = ref.current?.querySelector<HTMLElement>(
      'button:not(:disabled),a[href],input:not([type="hidden"]),textarea,select',
    );
    (firstControl || ref.current)?.focus();
    const handle = (event: KeyboardEvent) => {
      const dialogs = document.querySelectorAll(
        "[role=dialog][aria-modal=true]",
      );
      if (dialogs[dialogs.length - 1] !== ref.current) return;
      if (event.key === "Escape") closeRef.current();
      if (event.key === "Tab") {
        const nodes = ref.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),a,input,textarea,select,[tabindex="0"]',
        );
        if (!nodes?.length) return;
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        if (
          event.shiftKey &&
          (document.activeElement === first ||
            document.activeElement === ref.current ||
            !ref.current?.contains(document.activeElement))
        ) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", handle);
    return () => {
      document.removeEventListener("keydown", handle);
      previous?.focus();
    };
  }, []);
  return (
    <div className={`modal-backdrop ${drawer ? "drawer-backdrop" : ""}`}>
      <button
        type="button"
        className="modal-dismiss"
        aria-label="Close dialog"
        onClick={onClose}
        tabIndex={-1}
      />
      <div
        className={`modal ${wide ? "wide" : ""} ${drawer ? "drawer" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={ref}
      >
        <header>
          <h2>{title}</h2>
          <button
            className="icon-button"
            onClick={onClose}
            aria-label="Close"
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}
export function PageHeader({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {children && <div className="header-actions">{children}</div>}
    </header>
  );
}
export function Empty({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <section className="surface empty">
      <h2>{title}</h2>
      <p>{description}</p>
      {children}
    </section>
  );
}
export function ReferenceImage({
  kind = "library",
  index = 0,
  className = "",
}: {
  kind?: "library" | "formats" | "slideshow" | "home";
  index?: number;
  className?: string;
}) {
  if (kind === "library" || kind === "formats") {
    const isFormat = kind === "formats";
    const entry = isFormat ? formats[index] : initialPosts[index];
    if (!entry) return null;
    const slug = isFormat
      ? formats[index].slug.replace("?tab=", "-")
      : String(index);
    const height = isFormat
      ? 684
      : initialPosts[index].format === "Slideshow"
        ? 418
        : 592;
    const width = isFormat ? 384 : 334;
    return (
      <div
        className={`reference-image extracted-media ${className}`}
        style={{ aspectRatio: `${width}/${height}` }}
      >
        <img
          alt=""
          src={`/media/${isFormat ? "formats" : "posts"}/${slug}.webp`}
          width={width}
          height={height}
          loading="lazy"
          draggable={false}
        />
      </div>
    );
  }
  const positions =
    kind === "home" ? [[2518, 1205, 160, 82]] : [[1462, 626, 510, 682]];
  const [x, y, w, h] = positions[index % positions.length];
  return (
    <div
      className={`reference-image ${className}`}
      style={
        {
          aspectRatio: `${w}/${h}`,
          "--image-width": `${(2940 / w) * 100}%`,
          "--image-left": `${(-x / w) * 100}%`,
          "--image-top": `${(-y / h) * 100}%`,
        } as CSSProperties
      }
    >
      <img alt="" src={`/references/${kind}.png`} draggable={false} />
    </div>
  );
}
