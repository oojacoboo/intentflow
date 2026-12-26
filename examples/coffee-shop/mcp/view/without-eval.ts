import * as z from 'zod'

// A host forbids eval, and reports the attempt that Zod makes with the first schema unless told not to
z.config({ jitless: true })
