'use client';
import { useEffect, useRef, useState } from 'react';
import {
  readTicketDraft,
  serializeTicketDraft,
  TICKET_DRAFT_MAX_CHARS,
  TICKET_DRAFT_PREFIX,
} from '@/lib/auth-navigation';

export const DRAFT_KEY_PREFIX = TICKET_DRAFT_PREFIX;

type DraftFieldProps = {
  storageKey: string;
  name: string;
  as?: 'input' | 'textarea';
  defaultValue?: string;
  required?: boolean;
  maxLength?: number;
  rows?: number;
  committedIds?: string[];
  hasError?: boolean;
};

export function DraftField({
  storageKey,
  name,
  as = 'textarea',
  defaultValue = '',
  required = false,
  maxLength = TICKET_DRAFT_MAX_CHARS,
  rows = 4,
  committedIds = [],
  hasError = false,
}: DraftFieldProps) {
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const committedKey = committedIds.join(',');

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      const draft = readTicketDraft(raw, Date.now(), maxLength);
      if (!draft) {
        if (raw !== null) sessionStorage.removeItem(storageKey);
        return;
      }
      const committed = committedKey ? new Set(committedKey.split(',')) : null;
      if (!hasError && draft.requestId && committed?.has(draft.requestId)) {
        sessionStorage.removeItem(storageKey);
        return;
      }
      setValue(draft.value);
    } catch {
      // Storage may be disabled in private browsing or restricted contexts.
    }
  }, [storageKey, maxLength, hasError, committedKey]);

  useEffect(() => {
    const el = as === 'input' ? inputRef.current : textareaRef.current;
    const form = el?.form;
    if (!form) return;
    const onSubmit = () => {
      const current = el.value;
      const reqField = form.elements.namedItem('request');
      const requestId =
        reqField instanceof HTMLInputElement ? reqField.value : undefined;
      try {
        if (current.trim()) {
          sessionStorage.setItem(
            storageKey,
            serializeTicketDraft(current, Date.now(), maxLength, requestId),
          );
        } else {
          sessionStorage.removeItem(storageKey);
        }
      } catch {
        // Ignore storage errors so form submission always proceeds.
      }
    };
    form.addEventListener('submit', onSubmit);
    return () => form.removeEventListener('submit', onSubmit);
  }, [as, storageKey, maxLength]);

  function handleChange(next: string) {
    setValue(next);
    try {
      if (next.trim()) {
        sessionStorage.setItem(
          storageKey,
          serializeTicketDraft(next, Date.now(), maxLength),
        );
      } else {
        sessionStorage.removeItem(storageKey);
      }
    } catch {
      // Ignore storage errors while typing.
    }
  }

  if (as === 'input') {
    return (
      <input
        ref={inputRef}
        name={name}
        required={required}
        maxLength={maxLength}
        value={value}
        onChange={(e) => handleChange(e.target.value)}
      />
    );
  }

  return (
    <textarea
      ref={textareaRef}
      name={name}
      required={required}
      maxLength={maxLength}
      rows={rows}
      value={value}
      onChange={(e) => handleChange(e.target.value)}
    />
  );
}

export function DraftCleaner({
  committedIds,
  disabled = false,
}: {
  committedIds: string[];
  disabled?: boolean;
}) {
  const committedKey = committedIds.join(',');
  useEffect(() => {
    if (disabled || !committedKey) return;
    const committed = new Set(committedKey.split(','));
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (!key || !key.startsWith(DRAFT_KEY_PREFIX)) continue;
        const draft = readTicketDraft(sessionStorage.getItem(key), Date.now());
        if (!draft || (draft.requestId && committed.has(draft.requestId))) {
          toRemove.push(key);
        }
      }
      for (const key of toRemove) {
        sessionStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors.
    }
  }, [committedKey, disabled]);

  return null;
}
