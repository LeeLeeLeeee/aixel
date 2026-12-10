/**
 * The page's CSP has no 'unsafe-eval'. Zod tests eval with `new Function` when it makes its first object schema
 * (M33e's path schemas in `src/shared/effects/paths.ts`, made when that module loads), and the blocked test shows as a
 * console error. Jitless zod never tests it and checks the same way without generated code. `main.tsx` imports this
 * first, so it runs before any module that makes a schema.
 */
import { z } from 'zod'

z.config({ jitless: true })
