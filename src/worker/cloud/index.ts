// The cloud's Worker. It only passes connections on to the account they are for:
// it has 10 ms of computing for each.

import type { CloudEnv } from './brain'

export { Brain } from './brain'

export default {
  fetch: async () => new Response('Not found.', { status: 404 }),
} satisfies ExportedHandler<CloudEnv>
