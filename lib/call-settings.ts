import { z } from "zod";

export const callSettings = {
  getCalls: {
    input: z.null(),
    output: z.boolean(),
    tags: () => ["calls-enabled"],
  },
  setCalls: { input: z.boolean(), output: z.boolean() },
};
