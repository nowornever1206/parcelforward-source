import type { SVGProps } from "react";

// A small hand-drawn icon set (24x24, stroke based) so the UI needs no icon library.
export type IconName =
  | "dashboard" | "package" | "warehouse" | "truck" | "users" | "chart" | "settings"
  | "search" | "bell" | "plus" | "minus" | "check" | "x" | "camera" | "video" | "upload"
  | "scan" | "chevron-right" | "chevron-left" | "chevron-down" | "arrow-right" | "arrow-left"
  | "arrow-up" | "arrow-down" | "clock" | "alert" | "info" | "check-circle" | "x-circle"
  | "globe" | "plane" | "box" | "logout" | "menu" | "user" | "phone" | "mail" | "map-pin"
  | "tag" | "file" | "image" | "trash" | "edit" | "download" | "filter" | "calendar"
  | "shield" | "wifi-off" | "credit-card" | "list" | "ruler" | "clipboard" | "refresh"
  | "eye" | "lock" | "dot" | "inbox" | "message" | "home";

type Props = Omit<SVGProps<SVGSVGElement>, "name"> & { name: IconName; size?: number };

export function Icon({ name, size = 20, ...rest }: Props) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {paths[name]}
    </svg>
  );
}

const paths: Record<IconName, React.ReactNode> = {
  dashboard: (<><rect x="3" y="3" width="7" height="9" rx="1.5" /><rect x="14" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="12" width="7" height="9" rx="1.5" /><rect x="3" y="16" width="7" height="5" rx="1.5" /></>),
  package: (<><path d="M21 8 12 3 3 8v8l9 5 9-5V8Z" /><path d="m3.3 7.5 8.7 5 8.7-5" /><path d="M12 22V12.5" /></>),
  box: (<><path d="M21 8 12 3 3 8v8l9 5 9-5V8Z" /><path d="m3.3 7.5 8.7 5 8.7-5M12 22V12.5" /></>),
  warehouse: (<><path d="M3 21V9l9-5 9 5v12" /><path d="M8 21v-7h8v7" /><path d="M8 17h8" /></>),
  truck: (<><path d="M2 6h11v11H2z" /><path d="M13 10h4l4 4v3h-8" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="18" r="2" /></>),
  users: (<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.6-3.5 3.2-5.5 6.5-5.5s5.9 2 6.5 5.5" /><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.8c2 .7 3.2 2.5 3.5 5.2" /></>),
  chart: (<><path d="M4 20V4" /><path d="M4 20h16" /><path d="m7 15 4-5 3 3 5-7" /></>),
  settings: (<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" /></>),
  search: (<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>),
  bell: (<><path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" /><path d="M10.3 20a1.9 1.9 0 0 0 3.4 0" /></>),
  plus: (<path d="M12 5v14M5 12h14" />),
  minus: (<path d="M5 12h14" />),
  check: (<path d="m5 12.5 4.5 4.5L19 7.5" />),
  x: (<path d="M6 6l12 12M18 6 6 18" />),
  camera: (<><path d="M4 8h3l1.5-2.5h7L17 8h3v11H4Z" /><circle cx="12" cy="13" r="3.5" /></>),
  video: (<><rect x="3" y="6" width="13" height="12" rx="2" /><path d="m16 10 5-3v10l-5-3" /></>),
  upload: (<><path d="M12 16V4" /><path d="m7 9 5-5 5 5" /><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></>),
  scan: (<><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" /><path d="M4 12h16" /></>),
  "chevron-right": (<path d="m9 6 6 6-6 6" />),
  "chevron-left": (<path d="m15 6-6 6 6 6" />),
  "chevron-down": (<path d="m6 9 6 6 6-6" />),
  "arrow-right": (<path d="M5 12h14M13 6l6 6-6 6" />),
  "arrow-left": (<path d="M19 12H5M11 6l-6 6 6 6" />),
  "arrow-up": (<path d="M12 19V5M6 11l6-6 6 6" />),
  "arrow-down": (<path d="M12 5v14M6 13l6 6 6-6" />),
  clock: (<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>),
  alert: (<><path d="M10.3 4 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 16.5v.01" /></>),
  info: (<><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8v.01" /></>),
  "check-circle": (<><circle cx="12" cy="12" r="9" /><path d="m8 12.5 3 3 5-6" /></>),
  "x-circle": (<><circle cx="12" cy="12" r="9" /><path d="m9 9 6 6M15 9l-6 6" /></>),
  globe: (<><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3c2.6 2.7 3.8 5.7 3.8 9s-1.2 6.3-3.8 9c-2.6-2.7-3.8-5.7-3.8-9S9.4 5.7 12 3Z" /></>),
  plane: (<path d="M10.5 13.5 3 11l1-1.5 8 .5 4.5-5a1.7 1.7 0 0 1 2.4 2.4l-5 4.5.5 8-1.5 1-2.5-7.5-3 3-1-1.5 3-3Z" />),
  logout: (<><path d="M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4" /><path d="m16 8 4 4-4 4M20 12H9" /></>),
  menu: (<path d="M4 7h16M4 12h16M4 17h16" />),
  user: (<><circle cx="12" cy="8" r="4" /><path d="M4 20c.8-4 4-6 8-6s7.2 2 8 6" /></>),
  phone: (<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1Z" />),
  mail: (<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3.5 7 8.5 6 8.5-6" /></>),
  "map-pin": (<><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.800 12 21 12 21Z" /><circle cx="12" cy="9.5" r="2.5" /></>),
  tag: (<><path d="M3 12V4h8l10 10-8 8L3 12Z" /><circle cx="7.500" cy="8.500" r="1.200" /></>),
  file: (<><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8l-5-5Z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></>),
  image: (<><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.800" /><path d="m21 16-5-5-8 8" /></>),
  trash: (<><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3" /></>),
  edit: (<><path d="M4 20h4L19 9a2.800 2.800 0 0 0-4-4L4 16v4Z" /><path d="m13.500 6.500 4 4" /></>),
  download: (<><path d="M12 4v12" /><path d="m7 11 5 5 5-5" /><path d="M4 18v1a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1" /></>),
  filter: (<path d="M4 5h16l-6 8v6l-4-2v-4L4 5Z" />),
  calendar: (<><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>),
  shield: (<path d="M12 3 4 6v6c0 4.500 3.200 8 8 9 4.800-1 8-4.500 8-9V6l-8-3Z" />),
  "wifi-off": (<><path d="M2 8.500a15 15 0 0 1 4-2.500M22 8.500a15 15 0 0 0-7-3.400M5 12.500a10 10 0 0 1 3-1.800M19 12.500a10 10 0 0 0-3.400-2M9 16a5 5 0 0 1 6 0" /><path d="M12 20v.01M3 3l18 18" /></>),
  "credit-card": (<><rect x="2.500" y="5" width="19" height="14" rx="2" /><path d="M2.500 10h19M6 15h4" /></>),
  list: (<path d="M8 6h13M8 12h13M8 18h13M3.500 6h.01M3.500 12h.01M3.500 18h.01" />),
  ruler: (<><path d="m3 17 14-14 4 4L7 21l-4-4Z" /><path d="m8 8 2 2M11 5l2 2M5 11l2 2" /></>),
  clipboard: (<><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4h6v3H9zM9 12h6M9 16h4" /></>),
  refresh: (<><path d="M20 11a8 8 0 0 0-14.500-3.500L4 9" /><path d="M4 4v5h5M4 13a8 8 0 0 0 14.500 3.500L20 15" /><path d="M20 20v-5h-5" /></>),
  eye: (<><path d="M2 12s3.600-7 10-7 10 7 10 7-3.600 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>),
  lock: (<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>),
  dot: (<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none" />),
  inbox: (<><path d="M3 13h5l1.500 3h5L16 13h5" /><path d="M5.500 5h13l2.500 8v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6l2.500-8Z" /></>),
  message: (<path d="M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 4V6a1 1 0 0 1 1-1Z" />),
  home: (<><path d="M3 11 12 4l9 7" /><path d="M5 10v10h14V10M10 20v-6h4v6" /></>),
};
