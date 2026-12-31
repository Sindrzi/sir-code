import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { ProfileChanges, ProfilePage } from '../../shared/profile'
import { api } from './api'

export const useProfile = () => useQuery({ queryKey: ['profile'], queryFn: () => api<ProfilePage>('/profile'), staleTime: 60_000 })

/** Saves one after another, and shows each change at once. */
export function useSaveProfile() {
  const client = useQueryClient()
  return useMutation({
    mutationKey: ['profile'],
    scope: { id: 'profile' },
    mutationFn: (changes: ProfileChanges) => api<ProfilePage>('/profile', { method: 'PUT', json: changes }),
    onMutate: ({ done: _, ...changes }) => {
      client.setQueryData<ProfilePage>(['profile'], (page) => page && { ...page, ...changes })
    },
    onSuccess: (page) => {
      // An older answer must not undo a newer change that is still on its way.
      if (client.isMutating({ mutationKey: ['profile'] }) <= 1) client.setQueryData(['profile'], page)
      return client.invalidateQueries({ queryKey: ['me'] })
    },
    onError: () => client.invalidateQueries({ queryKey: ['profile'] }),
  })
}

const SIDE = 320

/** The middle square of a picture, small enough to keep with the profile. */
export async function squarePicture(file: Blob): Promise<string> {
  const address = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = address
    await image.decode().catch(() => {
      throw new Error('This file is not a picture the app can read. Try a PNG or JPEG.')
    })
    const side = Math.min(image.naturalWidth, image.naturalHeight) || SIDE
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = SIDE
    const draw = canvas.getContext('2d')
    if (!draw) throw new Error('Could not prepare this picture.')
    draw.imageSmoothingQuality = 'high'
    draw.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, SIDE, SIDE)
    return canvas.toDataURL('image/webp', 0.9)
  } finally {
    URL.revokeObjectURL(address)
  }
}
