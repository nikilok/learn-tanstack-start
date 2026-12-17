import { useId } from 'react';

// Upright shapes in the lens mark's 130×130 space; the group tilts them onto the lens (60,60 r38).
const CROWN =
  'M33,34 C35,19 38,9 42,1 C34,0 24,3 16,9 C20,-5 33,-17 52,-20 C72,-23 85,-8 87,8 C89,18 88,27 87,34Z';
const FLOP = 'M42,1 C34,0 24,3 16,9 C20,-5 33,-17 52,-20 C49,-13 45,-6 42,1Z';
const BACK_EDGE = 'M56,-20.5 C73,-22 85,-8 87,8 C89,18 88,27 87,34';
const TOP_EDGE = 'M17,6 C21,-5 33,-16 52,-19.5 C59,-20.6 65,-20.4 70,-18.5';
const FOLD = 'M42,1 C45,-6 48,-13 52,-20';
const CREASE = 'M43,4 C47,8 50,13 51,19';
const BRIM =
  'M24.6,31.3 A5.2,5.2 0 0 1 31.5,26.1 A5.2,5.2 0 0 1 39.1,22.2 A5.2,5.2 0 0 1 47.2,19.5 A5.2,5.2 0 0 1 55.7,18.2 A5.2,5.2 0 0 1 64.3,18.2 A5.2,5.2 0 0 1 72.8,19.5 A5.2,5.2 0 0 1 80.9,22.2 A5.2,5.2 0 0 1 88.5,26.1 A5.2,5.2 0 0 1 95.4,31.3 A5,5 0 0 1 96.2,42.5 A5,5 0 0 1 84.9,43.3 A6.5,6.5 0 0 1 78.6,38.9 A6.5,6.5 0 0 1 71.5,35.8 A6.5,6.5 0 0 1 63.9,34.2 A6.5,6.5 0 0 1 56.1,34.2 A6.5,6.5 0 0 1 48.5,35.8 A6.5,6.5 0 0 1 41.4,38.9 A6.5,6.5 0 0 1 35.1,43.3 A5,5 0 0 1 23.8,42.5 A5,5 0 0 1 24.6,31.3Z';
const BRIM_SHADOW = 'M37.2,42.8 A37,37 0 0 1 82.8,42.8';
const TUFTS =
  'M38.4,29.7 Q41.3,31 42.2,28 M51.5,28.3 Q54.1,30.3 56.1,27.7 M63.3,25.1 Q65,27.7 67.4,25.6 M75.3,29.9 Q76.6,33 79.6,31.7 M85,32 Q85.1,34.9 87.7,33.8';
const POM =
  'M21.1,8.4 A3.1,3.1 0 0 1 21.4,12.7 A3.1,3.1 0 0 1 19.3,16.4 A3.1,3.1 0 0 1 15.6,18.4 A3.1,3.1 0 0 1 11.3,18.1 A3.1,3.1 0 0 1 7.9,15.5 A3.1,3.1 0 0 1 6.4,11.5 A3.1,3.1 0 0 1 7.4,7.3 A3.1,3.1 0 0 1 10.4,4.3 A3.1,3.1 0 0 1 14.6,3.4 A3.1,3.1 0 0 1 18.6,5 A3.1,3.1 0 0 1 21.1,8.4Z';

// Degrees about the lens centre; negative is counter-clockwise, sloping the hat to the left.
const TILT = -20;

/**
 * A Santa hat for the lens mark, drawn in its 130×130 space (the logo's `translate(30, 10)`
 * group): a red crown flopping left, a white fur brim sloped across the top of the lens, and a
 * pom-pom hanging beside the frame. Ids are per instance. The web and desktop copies of this
 * file are one drawing: apps/desktop's SantaHat test keeps them byte-identical.
 */
export default function SantaHat() {
  const p = `hat${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <g transform={`rotate(${TILT} 60 60)`}>
      <defs>
        <linearGradient
          id={`${p}red`}
          gradientUnits="userSpaceOnUse"
          x1="24"
          y1="-20"
          x2="88"
          y2="30"
        >
          <stop offset="0" stopColor="#ff4a3d" />
          <stop offset="0.42" stopColor="#e5232b" />
          <stop offset="1" stopColor="#b3121f" />
        </linearGradient>
        <linearGradient
          id={`${p}under`}
          gradientUnits="userSpaceOnUse"
          x1="27"
          y1="-9"
          x2="31"
          y2="6"
        >
          <stop offset="0" stopColor="#5e040c" stopOpacity="0" />
          <stop offset="0.55" stopColor="#5e040c" stopOpacity="0.18" />
          <stop offset="1" stopColor="#5e040c" stopOpacity="0.62" />
        </linearGradient>
        <radialGradient
          id={`${p}ao`}
          gradientUnits="userSpaceOnUse"
          cx="60"
          cy="72"
          r="63"
        >
          <stop offset="0.83" stopColor="#5e040c" stopOpacity="0.55" />
          <stop offset="1" stopColor="#5e040c" stopOpacity="0" />
        </radialGradient>
        <radialGradient
          id={`${p}fur`}
          gradientUnits="userSpaceOnUse"
          cx="60"
          cy="72"
          r="56"
        >
          <stop offset="0.66" stopColor="#b7c2d3" />
          <stop offset="0.77" stopColor="#f1f5fa" />
          <stop offset="0.87" stopColor="#ffffff" />
          <stop offset="1" stopColor="#dde4ee" />
        </radialGradient>
        <linearGradient
          id={`${p}side`}
          gradientUnits="userSpaceOnUse"
          x1="24"
          y1="0"
          x2="98"
          y2="0"
        >
          <stop offset="0.55" stopColor="#7d8ca6" stopOpacity="0" />
          <stop offset="1" stopColor="#7d8ca6" stopOpacity="0.4" />
        </linearGradient>
        <radialGradient
          id={`${p}pom`}
          gradientUnits="userSpaceOnUse"
          cx="11.5"
          cy="7.5"
          r="12.5"
          fx="10"
          fy="6"
        >
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.48" stopColor="#f3f6fb" />
          <stop offset="1" stopColor="#b3bfd1" />
        </radialGradient>
        <clipPath id={`${p}lens`}>
          <circle cx="60" cy="60" r="38" />
        </clipPath>
        <clipPath id={`${p}crown`}>
          <path d={CROWN} />
        </clipPath>
      </defs>

      {/* Shadow the brim casts on the lens */}
      <path
        d={BRIM_SHADOW}
        transform="translate(0 1.5)"
        fill="none"
        stroke="#000c2e"
        strokeOpacity="0.3"
        strokeWidth="5"
        clipPath={`url(#${p}lens)`}
      />

      <path d={CROWN} fill={`url(#${p}red)`} />
      {/* Depth: shade by the brim, down the back and under the flop; light along the top */}
      <g clipPath={`url(#${p}crown)`} fill="none" strokeLinecap="round">
        <path d={CROWN} fill={`url(#${p}ao)`} />
        <path
          d={BACK_EDGE}
          stroke="#7a0712"
          strokeOpacity="0.38"
          strokeWidth="9"
        />
        <path d={FLOP} fill={`url(#${p}under)`} />
        <path d={FOLD} stroke="#5e040c" strokeOpacity="0.35" strokeWidth="3" />
        <path
          d={TOP_EDGE}
          stroke="#ff9a87"
          strokeOpacity="0.55"
          strokeWidth="3.2"
        />
        <path
          d={CREASE}
          stroke="#7a0712"
          strokeOpacity="0.3"
          strokeWidth="1.6"
        />
      </g>

      {/* Fur, outlined so it keeps its edge on the light theme */}
      <path
        d={BRIM}
        fill={`url(#${p}fur)`}
        stroke="#0b1f4d"
        strokeOpacity="0.2"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path d={BRIM} fill={`url(#${p}side)`} />
      <path
        d={TUFTS}
        fill="none"
        stroke="#a9b6c9"
        strokeOpacity="0.55"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
      <path
        d={POM}
        fill={`url(#${p}pom)`}
        stroke="#0b1f4d"
        strokeOpacity="0.2"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </g>
  );
}
