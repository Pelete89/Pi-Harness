/** @type {import('tailwindcss').Config} */

/**
 * Los colores son variables CSS (ver `src/index.css`, decisión D-13): los mismos
 * nombres de clase sirven para el tema claro y el oscuro. Se declaran como
 * `rgb(var(--x) / <alpha-value>)` para que sigan funcionando los modificadores
 * de opacidad (`bg-zinc-900/40`, `border-amber-500/40`…).
 */
const shade = (name) => `rgb(var(--${name}) / <alpha-value>)`;

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        accent: {
          DEFAULT: shade("amber-500"),
          dim: shade("amber-600"),
        },
        zinc: {
          50: shade("zinc-50"),
          100: shade("zinc-100"),
          200: shade("zinc-200"),
          300: shade("zinc-300"),
          400: shade("zinc-400"),
          500: shade("zinc-500"),
          600: shade("zinc-600"),
          700: shade("zinc-700"),
          800: shade("zinc-800"),
          900: shade("zinc-900"),
          950: shade("zinc-950"),
        },
        amber: {
          100: shade("amber-100"),
          200: shade("amber-200"),
          400: shade("amber-400"),
          500: shade("amber-500"),
          600: shade("amber-600"),
        },
        red: {
          300: shade("red-300"),
          400: shade("red-400"),
          500: shade("red-500"),
        },
        emerald: {
          300: shade("emerald-300"),
          500: shade("emerald-500"),
        },
        violet: { 300: shade("violet-300") },
        sky: { 300: shade("sky-300") },
        blue: { 300: shade("blue-300") },
      },
    },
  },
  plugins: [],
};
