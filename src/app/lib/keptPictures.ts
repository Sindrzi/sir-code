// The pictures an imported chat brought along. They are in the app's own
// database, and like everything there they are fetched with its key.

import { useQuery } from '@tanstack/react-query'

import { readError } from './api'
import { send } from './transport'

/** An attachment of an imported reply names its picture `kept:<id>`, a file that did not come `missing:<n>`. */
export const keptPictureId = (url: string): string | null => /^kept:([\w-]+)$/.exec(url)?.[1] ?? null
export const isMissingFile = (url: string): boolean => url.startsWith('missing:')
/** The same for an attachment mentioned in a message. */
export const keptMentionId = (ref: string): string | null => /^local-kept-([\w-]+)$/.exec(ref)?.[1] ?? null

/** The picture as an address the page can show, or undefined until it is here. */
export const useKeptPicture = (conversationId: string | undefined, pictureId: string | null) =>
  useQuery({
    queryKey: ['kept-picture', conversationId, pictureId],
    queryFn: async () => {
      const response = await send(`/conversations/${conversationId}/pictures/${pictureId}`)
      if (!response.ok) throw await readError(response)
      const picture = await response.blob()
      // A data URL needs nobody to let go of it when it is no longer shown.
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(picture)
      })
    },
    enabled: Boolean(conversationId && pictureId),
    staleTime: Infinity,
    retry: false,
  })
