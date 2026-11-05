# Fixture de conversación — casos de render del chat

Pegar este contenido como prompt para reproducir el mismo render en cada fase del
plan `docs/plan-chat-render.md`. Cubre todos los casos del diagnóstico.

---

## 1. Párrafo largo

Este es un párrafo deliberadamente largo para medir la longitud de línea de la columna de lectura. Debe ser posible leerlo sin girar la cabeza de un extremo al otro de la pantalla, y el texto no debe estirarse hasta los 2500 px cuando existe una columna de lectura con ancho máximo. La longitud ideal de línea está entre 65 y 90 caracteres; si el contenedor crece más allá, la legibilidad cae.

## 2. Énfasis y código en línea

Texto con **negrita**, *cursiva*, ***negrita y cursiva***, ~~tachado~~, `código en línea` y `const x = 42`. Un enlace: [documentación de Tauri](https://tauri.app). Una URL suelta autolink: https://vitejs.dev.

## 3. Encabezados

# Encabezado nivel 1
## Encabezado nivel 2
### Encabezado nivel 3

## 4. Listas

- Nivel uno
  - Nivel dos
    - Nivel tres
- Otro elemento del nivel uno
  1. Numerada anidada
  2. Segunda numerada anidada

1. Primer paso
2. Segundo paso
3. Tercer paso

- [x] Tarea hecha
- [ ] Tarea pendiente

## 5. Cita

> Una cita de bloque que debe tener un borde izquierdo distinto del borde de rol del
> mensaje, para que no se confundan.

## 6. Tabla GFM

| Columna A | Columna B | Columna C muy larga que fuerza el ancho | Columna D |
|---|:---:|---:|---|
| uno | dos | tres | cuatro |
| cinco | seis | siete | ocho |
| un valor bastante largo para probar el scroll | x | y | z |

## 7. Bloque de código con lenguaje

```tsx
import { useEffect, useRef } from "react";

export default function Chat({ messages }: { messages: string[] }) {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);
  return <div ref={endRef} />;
}
```

## 8. Bloque de código sin lenguaje

```
sin lenguaje declarado
  con sangría
	y tabulador
```

## 9. Bloque ancho (200 columnas)

```
0000000001000000000200000000030000000004000000000500000000600000000070000000008000000000900000000100000000011000000001200000000130000000014000000001500000000160000000017000000001800000000190000000020
```

## 10. Texto muy largo sin espacios

https://ejemplo-de-una-url-absurdamente-larga-sin-espacios-que-deberia-romper-o-hacer-scroll.example.com/ruta/muy/larga/que/no/cabe/en/la/columna/de/lectura?parametro=aaaabbbbccccddddeeeeffffgggghhhh

## 11. Mensaje de error

```
Error: ENOENT: no such file or directory, open '/home/pelete/.pi/agent/sessions/--encoded--/no-existe.jsonl'
    at async openSession (src/backend/piBridge.ts:123:11)
```
