import {
  Database,
  FlaskConical,
  Globe,
  type LucideIcon,
  Plug,
  Terminal,
  Waypoints,
  Webhook,
} from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The mark of each source and sink, by plugin type.
 *
 * Logos are the owners' own artwork, copied unchanged and drawn inline, so
 * nothing is requested from another server. They are trademarks of their
 * owners and only say which product a plugin talks to. Do not recolour or
 * redraw them, and read the owner's rules before adding one.
 */

interface Logo {
  viewBox: string;
  shapes: ReactNode;
}

// Redis, in its official red. Shape: Simple Icons (CC0-1.0), taken from
// redis.io/brand-guidelines. Use: redis.io/legal/trademark-policy, which lets a
// product name what it works with, with the attribution in apps/ui/README.md.
const REDIS: Logo = {
  viewBox: "0 0 24 24",
  shapes: (
    <path
      fill="#FF4438"
      d="M22.71 13.145c-1.66 2.092-3.452 4.483-7.038 4.483-3.203 0-4.397-2.825-4.48-5.12.701 1.484 2.073 2.685 4.214 2.63 4.117-.133 6.94-3.852 6.94-7.239 0-4.05-3.022-6.972-8.268-6.972-3.752 0-8.4 1.428-11.455 3.685C2.59 6.937 3.885 9.958 4.35 9.626c2.648-1.904 4.748-3.13 6.784-3.744C8.12 9.244.886 17.05 0 18.425c.1 1.261 1.66 4.648 2.424 4.648.232 0 .431-.133.664-.365a100.49 100.49 0 0 0 5.54-6.765c.222 3.104 1.748 6.898 6.014 6.898 3.819 0 7.604-2.756 9.33-8.965.2-.764-.73-1.361-1.261-.73zm-4.349-5.013c0 1.959-1.926 2.922-3.685 2.922-.941 0-1.664-.247-2.235-.568 1.051-1.592 2.092-3.225 3.21-4.973 1.972.334 2.71 1.43 2.71 2.619z"
    />
  ),
};

// NATS, in colour. Source: github.com/cncf/artwork, projects/nats/icon/color.
// Use: linuxfoundation.org/legal/trademark-usage (unaltered, no endorsement).
const NATS: Logo = {
  viewBox: "2.42 -0.33 280.40 289.90",
  shapes: (
    <>
      <path fill="#34a574" d="M142.8 5.3h134.7v109.2H142.8z" />
      <path fill="#27aae1" d="M8.1 5.3h134.7v109.2H8.1z" />
      <path fill="#8dc63f" d="M142.8 114.6h134.7v109.2H142.8z" />
      <path fill="#375c93" d="M8.1 114.6h134.7v109.2H8.1z" />
      <path fill="#8dc63f" d="M123 223.2l65.9 61v-61z" />
      <path fill="#375c93" d="M142.8 223.2l.7 19.2-21.1-19.7z" />
      <path fill="#fff" d="M198.6 146.5V56.1h32.2V173H182L83.5 81v92.1H51.2v-117h50.5l96.9 90.4z" />
    </>
  ),
};

// MQTT, the version for dark backgrounds. Source: github.com/mqtt/mqttorg-graphics,
// svg/mqtt-icon-solid.svg, whose readme allows it to show support of the protocol.
const MQTT: Logo = {
  viewBox: "0 0 320 320",
  shapes: (
    <>
      <path
        fill="#fff"
        d="M7.1,133.9v46.7c73.8,0.1,134,59.3,135,132.4h45.5C186.5,214.6,106.1,134.8,7.1,133.9z"
      />
      <path
        fill="#fff"
        d="M7.1,37.3v46.7c127.4,0.1,231.1,102.5,232.1,228.9h45.5C283.7,161.4,159.7,38.3,7.1,37.3z"
      />
      <path
        fill="#fff"
        d="M312.9,193.5V97.6c-11.8-16.1-25.9-33.4-40.4-47.8c-16-15.9-34.1-30.1-52.3-42.7H119 C207.3,38.9,278.1,107.2,312.9,193.5z"
      />
      <path
        fill="#606"
        d="M7.1,180.6v117.1c0,8.4,6.8,15.3,15.3,15.3H142C141,239.8,80.9,180.7,7.1,180.6z"
      />
      <path
        fill="#606"
        d="M7.1,84.1v49.8c99,0.9,179.4,80.7,180.4,179.1h51.7C238.2,186.6,134.5,84.2,7.1,84.1z"
      />
      <path
        fill="#606"
        d="M312.9,297.6V193.5C278.1,107.2,207.3,38.9,119,7.1H22.4c-8.4,0-15.3,6.8-15.3,15.3v15 c152.6,0.9,276.6,124,277.6,275.6h13C306.1,312.9,312.9,306.1,312.9,297.6z"
      />
      <path
        fill="#606"
        d="M272.6,49.8c14.5,14.4,28.6,31.7,40.4,47.8V22.4c0-8.4-6.8-15.3-15.3-15.3h-77.3 C238.4,19.7,256.6,33.9,272.6,49.8z"
      />
    </>
  ),
};

// Redpanda, its round icon. Source: github.com/redpanda-data/redpanda,
// docs/icon-redpanda.svg. No published logo rules were found (December 2026).
const REDPANDA: Logo = {
  viewBox: "0 0 300 300",
  shapes: (
    <>
      <circle cx="150" cy="150" r="150" fill="#E2401B" />
      <path
        fill="#fff"
        d="M252 85.5363L230.146 73L183.46 99.7789V100.589L150.5 81.6826L117.54 100.589V99.7789L70.8542 73L49 85.5363V155.03V188.778L150.5 247L252 188.778V155.03V85.5363ZM196.728 107.381L230.152 88.2109L238.746 93.1385V132.203L196.735 108.106V107.388L196.728 107.381ZM62.2677 93.1385L70.8608 88.2109L104.285 107.381V108.099L62.2743 132.197V93.1319L62.2677 93.1385ZM177.062 216.545L150.507 231.776L123.951 216.545V191.433L150.507 176.202L177.062 191.433V216.545ZM238.739 181.169L212.091 196.459V165.662L150.507 130.339L88.9224 165.662V196.459L62.2677 181.169V147.513L150.507 96.9L238.746 147.513V181.169H238.739Z"
      />
    </>
  ),
};

// GraphQL, in white: graphql.org/brand keeps the pink one for white backgrounds.
// Source: github.com/graphql/graphql.github.io (MIT), public/img/brand/logos/logo-white.svg.
const GRAPHQL: Logo = {
  viewBox: "0 0 100 100",
  shapes: (
    <g fill="#fff">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M50 6.90308L87.323 28.4515V71.5484L50 93.0968L12.677 71.5484V28.4515L50 6.90308ZM16.8647 30.8693V62.5251L44.2795 15.0414L16.8647 30.8693ZM50 13.5086L18.3975 68.2457H81.6025L50 13.5086ZM77.4148 72.4334H22.5852L50 88.2613L77.4148 72.4334ZM83.1353 62.5251L55.7205 15.0414L83.1353 30.8693V62.5251Z"
      />
      <circle cx="50" cy="9.3209" r="8.82" />
      <circle cx="85.2292" cy="29.6605" r="8.82" />
      <circle cx="85.2292" cy="70.3396" r="8.82" />
      <circle cx="50" cy="90.6791" r="8.82" />
      <circle cx="14.7659" cy="70.3396" r="8.82" />
      <circle cx="14.7659" cy="29.6605" r="8.82" />
    </g>
  ),
};

const LOGOS = new Map<string, Logo>([
  ["redis", REDIS],
  ["redis_streams", REDIS],
  ["nats", NATS],
  ["mqtt", MQTT],
  ["redpanda", REDPANDA],
  ["graphql", GRAPHQL],
]);

// Three products have a logo that may not be used here, so they get a plain icon:
// - RabbitMQ: "Use of the logos is reserved solely for use by Broadcom"
//   (rabbitmq.com/trademark-guidelines).
// - PostgreSQL: not beside other logos, and otherwise only with approval
//   (postgresql.org/about/policies/trademarks).
// - MySQL: no permission found; Oracle's logo page could not be read.
const ICONS = new Map<string, LucideIcon>([
  ["rabbitmq", Waypoints],
  ["postgres", Database],
  ["mysql", Database],
  ["rest", Globe],
  ["webhook", Webhook],
  ["console", Terminal],
  ["static", FlaskConical],
]);

/** Decorative: the name always stands beside it. */
export default function PluginIcon({ type, className }: { type: string; className?: string }) {
  const logo = LOGOS.get(type);
  if (logo) {
    return (
      <svg
        aria-hidden="true"
        focusable="false"
        viewBox={logo.viewBox}
        className={cn("size-4 shrink-0", className)}
        data-plugin-icon={type}
      >
        {logo.shapes}
      </svg>
    );
  }
  const Icon = ICONS.get(type) ?? Plug;
  return (
    <Icon
      aria-hidden="true"
      className={cn("size-4 shrink-0 text-muted-foreground", className)}
      data-plugin-icon={ICONS.has(type) ? type : "unknown"}
    />
  );
}
