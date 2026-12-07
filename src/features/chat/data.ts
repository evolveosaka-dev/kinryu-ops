import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import type { Shift } from '../../domain/types'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'

export type ChatKind = 'dm' | 'company' | 'store' | 'shift' | 'managers'

export interface ChatThread {
  id: string
  kind: ChatKind
  store_id: string | null
  business_date: string | null
  shift: Shift | null
  other_id: string | null
  other_name: string | null
  other_active: boolean | null
  last_message_at: string | null
  last_body: string | null
  last_author: string | null
  last_recalled: boolean
  unread: number
}

export interface ChatMessage {
  id: string
  author_id: string
  author_name: string
  body: string
  lang: string
  /** in my app language (null = not translated yet / not needed) */
  translation: string | null
  created_at: string
  edited_at: string | null
  recalled_at: string | null
  /** my own messages: how many others read it */
  read_count: number | null
  /** Storage paths in the private bucket "chat" (group notices by managers only) */
  images: string[] | null
}

export const CHAT_BUCKET = 'chat'
export const MAX_CHAT_IMAGES = 4

/** Upload one prepared photo for a group thread (managers only, RLS); returns its Storage path. */
export async function uploadChatImage(threadId: string, blob: Blob, mimeType: string): Promise<string> {
  const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg'
  const path = `${threadId}/${crypto.randomUUID()}.${ext}`
  const { error } = await supabase.storage.from(CHAT_BUCKET).upload(path, blob, { contentType: mimeType, upsert: false })
  if (error) throw error
  return path
}

/** Signed URLs (1 h) for the photos of the messages shown. */
export function useChatImageUrls(paths: string[]) {
  const sorted = [...new Set(paths)].sort()
  return useQuery({
    queryKey: ['chat', 'images', sorted],
    enabled: sorted.length > 0,
    staleTime: 50 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.storage.from(CHAT_BUCKET).createSignedUrls(sorted, 3600)
      if (error) throw error
      return new Map(data.filter((d) => d.signedUrl && d.path).map((d) => [d.path!, d.signedUrl!]))
    },
  })
}

/** 連絡 list (RPC chat_inbox: groups are created on first view). */
export function useInbox(enabled = true) {
  return useQuery({
    queryKey: ['chat', 'inbox'],
    enabled,
    staleTime: 15_000,
    refetchInterval: 60_000,
    queryFn: async () => unwrap<ChatThread[]>(await supabase.rpc('chat_inbox')),
  })
}

export const unreadTotal = (threads: ChatThread[] | undefined) => (threads ?? []).reduce((s, t) => s + t.unread, 0)

/** Newest 100 messages of a thread (oldest first for display). */
export function useThreadMessages(threadId: string) {
  return useQuery({
    queryKey: ['chat', 'messages', threadId],
    refetchInterval: 30_000,
    queryFn: async () =>
      unwrap<ChatMessage[]>(await supabase.rpc('chat_thread_messages', { p_thread: threadId, p_limit: 100 })).reverse(),
  })
}

/** Accepted the 連絡 notice (who can read what). */
export function useChatNotice() {
  return useQuery({
    queryKey: ['chat', 'notice'],
    staleTime: Infinity,
    queryFn: async () => {
      const rows = unwrap<{ accepted_at: string }[]>(await supabase.from('chat_notice').select('accepted_at'))
      return rows.length > 0
    },
  })
}

export function useAcceptChatNotice() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => unwrap(await supabase.rpc('chat_accept_notice')),
    onSuccess: () => queryClient.setQueryData(['chat', 'notice'], true),
  })
}

export function useOpenDm() {
  return useMutation({
    mutationFn: async (other: string) => unwrap<string>(await supabase.rpc('chat_open_dm', { p_other: other })),
  })
}

export function useSendMessage(threadId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ body, clientId, images }: { body: string; clientId: string; images?: string[] }) =>
      unwrap<string>(await supabase.rpc('chat_send', { p_thread: threadId, p_body: body, p_client: clientId, p_images: images?.length ? images : null })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['chat', 'messages', threadId] })
      void queryClient.invalidateQueries({ queryKey: ['chat', 'inbox'] })
    },
  })
}

/** Edit (body) or recall (null) my message within 1 minute. */
export function useChangeMessage(threadId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: string | null }) =>
      unwrap(await supabase.rpc('chat_change', { p_message: id, p_body: body })),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['chat', 'messages', threadId] }),
  })
}

export async function markRead(threadId: string) {
  await supabase.rpc('chat_mark_read', { p_thread: threadId })
}

/** Ask the server to translate these messages into my language (saved on the message for everyone like me). */
export async function translateMessages(ids: string[]): Promise<number> {
  if (ids.length === 0) return 0
  const { data, error } = await supabase.functions.invoke<{ translated: number }>('chat-translate', { body: { ids } })
  if (error) throw error
  return data?.translated ?? 0
}

/** Live updates: any new / changed message I may read refreshes the list and the open thread. */
export function useChatRealtime(userId: string | undefined) {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!userId) return
    const channel = supabase
      .channel(`chat-${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_messages' }, (payload) => {
        const row = (payload.new ?? payload.old) as { thread_id?: string } | null
        void queryClient.invalidateQueries({ queryKey: ['chat', 'inbox'] })
        if (row?.thread_id) void queryClient.invalidateQueries({ queryKey: ['chat', 'messages', row.thread_id] })
      })
      .subscribe()
    return () => {
      void supabase.removeChannel(channel)
    }
  }, [userId, queryClient])
}
