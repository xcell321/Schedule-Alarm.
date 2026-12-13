import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Alert, BackHandler, KeyboardAvoidingView, Platform, Pressable, SafeAreaView, ScrollView, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as Linking from 'expo-linking';
import type { ParsedEvent, ScheduleEvent } from '../lib/types';
import type { ScheduleOutcome } from '../lib/notifications';
import { fileNameFromUri } from '../lib/attachment';
import { clearOcrApiKey, loadOcrApiKey, readPhotoText, saveOcrApiKey } from '../lib/ocrSpace';
import { newAlarm, newEventId } from '../lib/types';
import { deriveEndTimeNextDay, durationWarning, fieldErrors, type EventField } from '../lib/validateEvent';
import { requestDiscardConfirmation, shouldPromptDiscard } from '../lib/discardPrompt';
import { toLocalIsoDate } from '../lib/dates';
import { formatDateLong, parseSchedule, parseScheduleTableText, type ParseResult } from '../lib/parseSchedule';
import PrimaryButton from '../components/PrimaryButton';
import SchedulingStatusBanner from '../components/SchedulingStatusBanner';
import { colors, radius, shadow, spacing, WEEKDAYS_FULL, WEEKDAYS_SHORT } from '../theme';

type Props = {
  onBack: () => void;
  onSave: (event: ScheduleEvent) => Promise<boolean>;
  /** Latest scheduling outcome — the status is visible from Upload too (C5/S25). */
  scheduleOutcome?: ScheduleOutcome | null;
};

type Draft = {
  /** Stable id — draft rows are keyed by this, never by index (S20). */
  id: string;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  /** True when the end time wraps past midnight to the next day. */
  endTimeNextDay?: boolean;
  location: string;
  repeatWeekdays: number[];
};

const todayIso = () => toLocalIsoDate(new Date());

const STEPS = [
  'Upload a photo, screenshot, PDF or text',
  'The app reads the date & time for you',
  'Your alarm is set automatically',
];

export default function UploadScreen({ onBack, onSave, scheduleOutcome }: Props) {
  const [text, setText] = useState('');
  const [showTextInput, setShowTextInput] = useState(false);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [attached, setAttached] = useState<string | null>(null);
  /** S38: the attached file's display name — the picker reports it
   * (DocumentPicker `name`, ImagePicker `fileName`); the URI-derived
   * name is only the fallback. The raw URI is never rendered. */
  const [attachedName, setAttachedName] = useState<string | null>(null);
  const [parseFailed, setParseFailed] = useState(false);
  const [droppedLines, setDroppedLines] = useState<string[]>([]);
  const [savingIndex, setSavingIndex] = useState<number | null>(null);
  /** Cloud OCR (T2/T4): the saved OCR.space key (null = demo key), the
   * key field text, and the last save/clear outcome, shown in place. */
  const [ocrKey, setOcrKey] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState('');
  const [keyStatus, setKeyStatus] = useState<string | null>(null);
  /** A photo read is in flight — the drop zone waits for it. */
  const [ocrReading, setOcrReading] = useState(false);
  /** Demo-key notice after a read — the user sees which key was used. */
  const [ocrNotice, setOcrNotice] = useState<string | null>(null);
  /** D13/W46: per-draft inline errors, keyed by stable draft id. */
  const [draftErrors, setDraftErrors] = useState<Record<string, Partial<Record<EventField, string>>>>({});
  /** D13/W47: focus targets for return-key chaining within a draft. */
  const inputRefs = useRef<Record<string, ComponentRef<typeof TextInput> | null>>({});
  /** S64: ref-based in-flight guard — state alone lets a same-frame
   * double-tap through before the re-render lands. */
  const savingRef = useRef(false);

  /** D6/W36: Android Back prompts before a draft is lost. A clean
   * screen returns false so App's handler navigates home. R7-W9: the
   * prompt is the one shared helper, so the copy matches every other
   * back path. */
  const isDirty = drafts.length > 0 || text.trim() !== '' || attached !== null;
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (shouldPromptDiscard(isDirty)) {
        requestDiscardConfirmation(isDirty, onBack);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [isDirty, onBack]);

  /** R7-W9: the header Back goes through the same shared discard prompt
   * as hardware Back — iOS has no hardware Back, so before this the
   * prompt never appeared there. Clean goes straight back. */
  const handleBack = () => {
    requestDiscardConfirmation(isDirty, onBack);
  };

  /** T2: the saved OCR key loads once, on mount — the field shows it
   * masked, and a blank field means the shared demo key. */
  useEffect(() => {
    let cancelled = false;
    void loadOcrApiKey().then((key) => {
      if (cancelled) return;
      setOcrKey(key);
      setKeyInput(key ?? '');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const saveKey = async () => {
    const ok = await saveOcrApiKey(keyInput);
    if (!ok) {
      setKeyStatus('Could not save the key — try again.');
      return;
    }
    const key = keyInput.trim() === '' ? null : keyInput.trim();
    setOcrKey(key);
    setKeyStatus(
      key
        ? 'Key saved — photo reading will use your key.'
        : 'Key cleared — photo reading will use the shared demo key.',
    );
  };

  const clearKey = async () => {
    const ok = await clearOcrApiKey();
    if (!ok) {
      setKeyStatus('Could not clear the key — try again.');
      return;
    }
    setOcrKey(null);
    setKeyInput('');
    setKeyStatus('Key cleared — photo reading will use the shared demo key.');
  };

  const pickImage = async (fromCamera: boolean) => {
    try {
      // W25: the camera needs the camera permission, not the
      // media-library one — on a device that enforces them separately
      // the camera path failed or offered no proper grant/deny choice.
      // The gallery path keeps the media-library request.
      if (fromCamera) {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (perm.status !== 'granted') {
          Alert.alert('Permission needed', 'Allow camera access so you can take a photo of your schedule.', [
            { text: 'Open Settings', onPress: () => void Linking.openSettings() },
            { text: 'Cancel', style: 'cancel' },
          ]);
          return;
        }
      } else {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (perm.status !== 'granted') {
          // W49: a denied permission cannot be re-asked in-app, so the
          // denial Alert itself offers the way back to Settings.
          Alert.alert('Permission needed', 'Allow photo access so you can pick your schedule.', [
            { text: 'Open Settings', onPress: () => void Linking.openSettings() },
            { text: 'Cancel', style: 'cancel' },
          ]);
          return;
        }
      }
      // T4: phone photos at full quality are often over the OCR.space
      // free plan's 1 MB limit, so the pick is taken at 0.7 — still
      // readable, small enough to send.
      const result = fromCamera
        ? await ImagePicker.launchCameraAsync({ quality: 0.7 })
        : await ImagePicker.launchImageLibraryAsync({ quality: 0.7 });
      if (!result.canceled && result.assets?.[0]?.uri) {
        const asset = result.assets[0];
        setAttached(asset.uri);
        setAttachedName(asset.fileName ?? fileNameFromUri(asset.uri));
        // T4: the photo is read by Cloud OCR now — no more "not wired
        // up" dead end. The text goes through the same editable draft
        // cards as pasted text; nothing saves until the user taps Save.
        void readPhoto(asset.uri);
      }
    } catch {
      Alert.alert('Could not open the picker', 'Try pasting the schedule as text instead.');
      setShowTextInput(true);
    }
  };

  const pickPdf = async () => {
    try {
      // S38: no cache copy is created — nothing in this build reads the
      // PDF (OCR is not wired up), so a `copyToCacheDirectory` copy
      // would sit in the cache forever with no cleanup.
      const result = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: false });
      if (!result.canceled && result.assets?.[0]?.uri) {
        const asset = result.assets[0];
        setAttached(asset.uri);
        setAttachedName(asset.name ?? fileNameFromUri(asset.uri));
        Alert.alert(
          'PDF attached',
          'PDF text reading is not wired up in this build yet — paste or type the schedule text below and the app will read the date and time.',
        );
        setShowTextInput(true);
      }
    } catch {
      Alert.alert('Could not open the picker', 'Try pasting the schedule as text instead.');
      setShowTextInput(true);
    }
  };

  /** T4: read a schedule photo with Cloud OCR, then show the text as
   * editable drafts — the same cards as pasted text. A failed read
   * says so plainly and offers paste/type instead; it never fails
   * silently and never saves anything on its own. */
  const readPhoto = async (uri: string) => {
    setOcrReading(true);
    setOcrNotice(null);
    try {
      const result = await readPhotoText(uri, ocrKey);
      if (result.ok) {
        if (result.usedDemoKey) {
          setOcrNotice('Read with the shared demo key — add your own free OCR key below for reliable reading.');
        }
        readOcrText(result.text);
      } else {
        Alert.alert('Could not read the photo', result.message);
        setShowTextInput(true);
      }
    } catch {
      Alert.alert(
        'Could not read the photo',
        'Something went wrong while reading the photo — try again, or paste the schedule as text.',
      );
      setShowTextInput(true);
    } finally {
      setOcrReading(false);
    }
  };

  /** Shared by the paste path and the OCR path: turn parsed events
   * into editable draft cards, and show what could not be read. */
  const showParsed = (result: ParseResult) => {
    const list: ParsedEvent[] = result.events;
    setDroppedLines(result.dropped);
    if (list.length === 0) {
      setParseFailed(true);
      setDrafts([{ id: newEventId(), title: '', date: todayIso(), startTime: '08:00', endTime: '09:00', location: '', repeatWeekdays: [] }]);
      return;
    }
    setParseFailed(false);
    setDrafts(
      list.map((p) => ({
        id: newEventId(),
        title: p.title ?? '',
        date: p.date ?? todayIso(),
        startTime: p.startTime ?? '08:00',
        endTime: p.endTime ?? '09:00',
        endTimeNextDay: p.endTimeNextDay || undefined,
        location: p.location ?? '',
        repeatWeekdays: p.repeatWeekdays ?? [],
      })),
    );
  };

  const readText = () => {
    if (!text.trim()) {
      Alert.alert('Nothing to read', 'Paste or type your schedule first.');
      return;
    }
    showParsed(parseSchedule(text));
  };

  /** OCR text is a table (one row per line), so it goes through the
   * table parser — the paste parser would miss NN rows and table
   * rooms. The drafts are identical either way. */
  const readOcrText = (ocrText: string) => {
    showParsed(parseScheduleTableText(ocrText));
  };

  const saveDraft = async (draft: Draft, index: number) => {
    // D13/W46: every error renders inline next to its field; the Alert
    // survives only for an error no field owns (none exists today).
    const errors = fieldErrors({
      title: draft.title,
      date: draft.date,
      startTime: draft.startTime,
      endTime: draft.endTime,
      endTimeNextDay: draft.endTimeNextDay,
      // R6 W1: the past check needs the repeat days — without them a
      // repeating event whose next occurrence is future is refused.
      repeatWeekdays: draft.repeatWeekdays,
    });
    if (Object.keys(errors).length > 0) {
      setDraftErrors((prev) => ({ ...prev, [draft.id]: errors }));
      return;
    }
    if (savingRef.current) return;
    savingRef.current = true;
    setSavingIndex(index);
    try {
      const event: ScheduleEvent = {
        id: newEventId(),
        title: draft.title.trim(),
        date: draft.date,
        startTime: draft.startTime,
        endTime: draft.endTime,
        ...(draft.endTimeNextDay ? { endTimeNextDay: true as const } : {}),
        location: draft.location.trim(),
        repeatWeekdays: draft.repeatWeekdays,
        alarms: [newAlarm(120), newAlarm(30)],
        createdAt: new Date().toISOString(),
      };
      // Keep the draft when the save fails (R3-W16) — the user can
      // retry from the same draft instead of retyping it.
      if (await onSave(event)) {
        setDrafts((prev) => prev.filter((_, i) => i !== index));
      }
    } finally {
      savingRef.current = false;
      setSavingIndex(null);
    }
  };

  const updateDraft = (index: number, patch: Partial<Draft>) => {
    // R7 W5: the next-day flag is re-derived from the edited times on
    // every start/end patch, never carried stale from the parse — a
    // 23:30–00:30 night class edited to start 08:00 must not keep a
    // stale flag (or lack one) when it is saved.
    setDrafts((prev) =>
      prev.map((d, i) => {
        if (i !== index) return d;
        const next = { ...d, ...patch };
        if (patch.startTime !== undefined || patch.endTime !== undefined) {
          next.endTimeNextDay = deriveEndTimeNextDay(next.startTime, next.endTime) || undefined;
        }
        return next;
      }),
    );
    const draft = drafts[index];
    if (!draft) return;
    const changed = (Object.keys(patch) as (keyof Draft)[]).filter((k) =>
      ['title', 'date', 'startTime', 'endTime'].includes(k),
    ) as EventField[];
    if (changed.length === 0) return;
    setDraftErrors((prev) => {
      const current = prev[draft.id];
      if (!current) return prev;
      const next = { ...current };
      for (const field of changed) delete next[field];
      return { ...prev, [draft.id]: next };
    });
  };

  /** R7 W10: toggle one repeat day on a draft — same sorted-set shape
   * as Detail's toggleRepeat, so saveDraft persists exactly what the
   * card shows. */
  const toggleDraftRepeatDay = (index: number, day: number) => {
    const draft = drafts[index];
    if (!draft) return;
    const next = draft.repeatWeekdays.includes(day)
      ? draft.repeatWeekdays.filter((d) => d !== day)
      : [...draft.repeatWeekdays, day].sort((a, b) => a - b);
    updateDraft(index, { repeatWeekdays: next });
  };

  const options: { label: string; sub: string; onPress: () => void }[] = [
    { label: 'Camera', sub: 'Take a photo', onPress: () => pickImage(true) },
    { label: 'Screenshot', sub: 'From your gallery', onPress: () => pickImage(false) },
    { label: 'PDF', sub: 'Class schedule PDF', onPress: pickPdf },
    { label: 'Text', sub: 'Paste or type it', onPress: () => setShowTextInput(true) },
  ];

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Pressable onPress={handleBack} hitSlop={12} style={{ paddingRight: 12 }} accessibilityLabel="Back" accessibilityRole="button">
            <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>{'< '}</Text>
          </Pressable>
          <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>Add schedule</Text>
        </View>
        <Text style={{ fontSize: 15, color: colors.muted, marginTop: 8, lineHeight: 21 }}>
          Upload your schedule and the app reads the date and time for you.
        </Text>

        <View style={{ marginTop: 12 }}>
          <SchedulingStatusBanner outcome={scheduleOutcome ?? null} />
        </View>

        {/* drop zone */}
        <Pressable
          onPress={() => pickImage(false)}
          disabled={ocrReading}
          accessibilityLabel="Upload a photo of your schedule"
          style={({ pressed }) => ({
            backgroundColor: colors.card,
            borderRadius: radius.lg,
            borderWidth: 2,
            borderColor: colors.navy,
            borderStyle: 'dashed',
            height: 180,
            alignItems: 'center',
            justifyContent: 'center',
            marginTop: 20,
            opacity: pressed ? 0.85 : 1,
          })}
        >
          <Text style={{ fontSize: 30, fontWeight: '700', color: colors.navy }}>+</Text>
          <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink, marginTop: 8 }}>Tap to upload</Text>
          <Text style={{ fontSize: 13, color: colors.muted, marginTop: 4 }}>Photo or screenshot from your gallery</Text>
        </Pressable>
        {attached && (
          <Text style={{ fontSize: 13, color: colors.muted, marginTop: 8 }} numberOfLines={1}>
            Attached: {attachedName ?? fileNameFromUri(attached)}
          </Text>
        )}
        {ocrReading && (
          <Text style={{ fontSize: 13, color: colors.muted, marginTop: 8 }}>Reading photo…</Text>
        )}
        {ocrNotice && (
          <Text style={{ fontSize: 13, color: colors.amberDark, marginTop: 8 }}>{ocrNotice}</Text>
        )}

        {/* option cards */}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 16 }}>
          {options.map((o) => (
            <Pressable
              key={o.label}
              onPress={o.onPress}
              style={({ pressed }) => ({
                width: '48%',
                backgroundColor: colors.card,
                borderRadius: radius.lg,
                borderWidth: 1,
                borderColor: colors.border,
                padding: 16,
                marginBottom: 12,
                minHeight: 72,
                opacity: pressed ? 0.85 : 1,
                ...shadow,
              })}
            >
              <Text style={{ fontSize: 14, fontWeight: '600', color: colors.ink }}>{o.label}</Text>
              <Text style={{ fontSize: 13, color: colors.muted, marginTop: 4 }}>{o.sub}</Text>
            </Pressable>
          ))}
        </View>

        {/* OCR API key — the photo is sent to OCR.space to be read, so
         * the key lives here, where the feature is used. No key is ever
         * hardcoded: blank means the shared demo key. */}
        <View
          style={{
            backgroundColor: colors.card,
            borderRadius: radius.lg,
            borderWidth: 1,
            borderColor: colors.border,
            padding: 16,
            marginTop: 4,
            ...shadow,
          }}
        >
          <Text style={{ fontSize: 14, fontWeight: '600', color: colors.ink }}>OCR API key</Text>
          <Text style={{ fontSize: 13, color: colors.muted, marginTop: 4, lineHeight: 19 }}>
            Photo reading sends the photo to OCR.space. Get your own free key at ocr.space/ocrapi/freekey — without
            one, the shared demo key is used and may be rate-limited.
          </Text>
          <TextInput
            value={keyInput}
            accessibilityLabel="OCR API key"
            onChangeText={setKeyInput}
            placeholder="Paste your OCR.space key"
            placeholderTextColor={colors.muted}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            style={[field, { marginTop: 12 }]}
          />
          <View style={{ flexDirection: 'row', marginTop: 12 }}>
            <View style={{ flex: 1, marginRight: 8 }}>
              <PrimaryButton title="Save key" onPress={() => void saveKey()} />
            </View>
            <View style={{ flex: 1 }}>
              <PrimaryButton title="Clear key" variant="secondary" onPress={() => void clearKey()} />
            </View>
          </View>
          {keyStatus && (
            <Text style={{ fontSize: 13, color: colors.muted, marginTop: 8 }}>{keyStatus}</Text>
          )}
          <Text style={{ fontSize: 13, color: colors.muted, marginTop: 8 }}>
            {ocrKey ? 'Your key is saved on this phone.' : 'No key saved — using the shared demo key.'}
          </Text>
        </View>

        {/* text input */}
        {showTextInput && (
          <View style={{ marginTop: 4 }}>
            <TextInput
              value={text}
              accessibilityLabel="Schedule text"
              onChangeText={setText}
              placeholder={`Paste your schedule here, e.g. IAS 301 Lab, ${formatDateLong(toLocalIsoDate(new Date()))}, 8:00–10:00 AM, Room 204`}
              placeholderTextColor={colors.muted}
              multiline
              numberOfLines={5}
              style={{
                backgroundColor: colors.card,
                borderRadius: radius.lg,
                borderWidth: 1,
                borderColor: colors.border,
                padding: 16,
                fontSize: 15,
                color: colors.ink,
                minHeight: 120,
                textAlignVertical: 'top',
              }}
            />
            <View style={{ marginTop: 12 }}>
              <PrimaryButton title="Read my schedule" onPress={readText} />
            </View>
          </View>
        )}

        {/* lines the parser could not read — shown, never silently dropped */}
        {droppedLines.length > 0 && (
          <View
            style={{
              backgroundColor: colors.card,
              borderRadius: radius.lg,
              borderWidth: 1,
              borderColor: colors.border,
              padding: 16,
              marginTop: 12,
            }}
          >
            <Text style={{ fontSize: 14, fontWeight: '600', color: colors.ink }}>
              {droppedLines.length} {droppedLines.length === 1 ? 'line' : 'lines'} could not be read:
            </Text>
            {droppedLines.map((line, i) => (
              <Text key={`${i}-${line}`} numberOfLines={2} style={{ fontSize: 13, color: colors.muted, marginTop: 6 }}>
                • {line}
              </Text>
            ))}
          </View>
        )}

        {/* "We found:" preview — editable before saving */}
        {drafts.length > 0 && (
          <View style={{ marginTop: 20 }}>
            <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink, marginBottom: 12 }}>
              {parseFailed ? 'We could not find a date or time — fill it in:' : 'We found:'}
            </Text>
            {drafts.map((d, i) => {
              // R7 W5: non-blocking duration warning — warns only, the
              // draft still saves.
              const longWarning = durationWarning(d.startTime, d.endTime, d.endTimeNextDay ?? false);
              return (
              <View
                key={d.id}
                style={{
                  backgroundColor: colors.card,
                  borderRadius: radius.lg,
                  borderWidth: 1,
                  borderColor: colors.border,
                  padding: 16,
                  marginBottom: 12,
                  ...shadow,
                }}
              >
                <Text style={{ fontSize: 13, fontWeight: '600', color: colors.muted }}>TITLE</Text>
                <TextInput
                  ref={(el) => {
                    inputRefs.current[`${d.id}:title`] = el;
                  }}
                  value={d.title}
                  accessibilityLabel="Event title"
                  onChangeText={(v) => updateDraft(i, { title: v })}
                  placeholder="Event title"
                  placeholderTextColor={colors.muted}
                  returnKeyType="next"
                  onSubmitEditing={() => inputRefs.current[`${d.id}:date`]?.focus()}
                  style={[field, draftErrors[d.id]?.title ? errorField : null]}
                />
                {draftErrors[d.id]?.title ? <Text style={errorText}>{draftErrors[d.id]?.title}</Text> : null}
                <View style={{ flexDirection: 'row', marginTop: 12 }}>
                  <View style={{ flex: 1, marginRight: 8 }}>
                    <Text style={{ fontSize: 13, fontWeight: '600', color: colors.muted }}>DATE</Text>
                    <TextInput
                      ref={(el) => {
                        inputRefs.current[`${d.id}:date`] = el;
                      }}
                      value={d.date}
                      accessibilityLabel="Event date"
                      onChangeText={(v) => updateDraft(i, { date: v })}
                      placeholder={toLocalIsoDate(new Date())}
                      placeholderTextColor={colors.muted}
                      keyboardType="numbers-and-punctuation"
                      returnKeyType="next"
                      onSubmitEditing={() => inputRefs.current[`${d.id}:start`]?.focus()}
                      style={[field, draftErrors[d.id]?.date ? errorField : null]}
                    />
                    {draftErrors[d.id]?.date ? <Text style={errorText}>{draftErrors[d.id]?.date}</Text> : null}
                  </View>
                  <View style={{ flex: 1, marginRight: 8 }}>
                    <Text style={{ fontSize: 13, fontWeight: '600', color: colors.muted }}>START</Text>
                    <TextInput
                      ref={(el) => {
                        inputRefs.current[`${d.id}:start`] = el;
                      }}
                      value={d.startTime}
                      accessibilityLabel="Start time"
                      onChangeText={(v) => updateDraft(i, { startTime: v })}
                      placeholder="08:00"
                      placeholderTextColor={colors.muted}
                      keyboardType="numbers-and-punctuation"
                      returnKeyType="next"
                      onSubmitEditing={() => inputRefs.current[`${d.id}:end`]?.focus()}
                      style={[field, draftErrors[d.id]?.startTime ? errorField : null]}
                    />
                    {draftErrors[d.id]?.startTime ? <Text style={errorText}>{draftErrors[d.id]?.startTime}</Text> : null}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 13, fontWeight: '600', color: colors.muted }}>END</Text>
                    <TextInput
                      ref={(el) => {
                        inputRefs.current[`${d.id}:end`] = el;
                      }}
                      value={d.endTime}
                      accessibilityLabel="End time"
                      onChangeText={(v) => updateDraft(i, { endTime: v })}
                      placeholder="10:00"
                      placeholderTextColor={colors.muted}
                      keyboardType="numbers-and-punctuation"
                      returnKeyType="done"
                      onSubmitEditing={() => void saveDraft(d, i)}
                      style={[field, draftErrors[d.id]?.endTime ? errorField : null]}
                    />
                    {draftErrors[d.id]?.endTime ? <Text style={errorText}>{draftErrors[d.id]?.endTime}</Text> : null}
                  </View>
                </View>
                {/* R7 W10: LOCATION + REPEAT rows — the draft card used to
                 * render TITLE/DATE/START/END only while saveDraft silently
                 * persisted location + repeatWeekdays. Both rows are
                 * editable in place before save; saveDraft persists
                 * exactly what the card shows. */}
                <Text style={{ fontSize: 13, fontWeight: '600', color: colors.muted, marginTop: 12 }}>LOCATION</Text>
                <TextInput
                  value={d.location}
                  accessibilityLabel="Location"
                  onChangeText={(v) => updateDraft(i, { location: v })}
                  placeholder="No location"
                  placeholderTextColor={colors.muted}
                  returnKeyType="done"
                  style={field}
                />
                <Text style={{ fontSize: 13, fontWeight: '600', color: colors.muted, marginTop: 12 }}>REPEAT</Text>
                <Text style={{ fontSize: 13, color: colors.muted, marginTop: 4 }}>
                  {d.repeatWeekdays.length === 0
                    ? 'Does not repeat'
                    : [...d.repeatWeekdays].sort((a, b) => a - b).map((day) => WEEKDAYS_SHORT[day]).join(', ')}
                </Text>
                {/* Same labeled repeat chips as Detail — same labels,
                 * same styling; no second chip component. */}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 8 }}>
                  {WEEKDAYS_SHORT.map((name, day) => {
                    const on = d.repeatWeekdays.includes(day);
                    return (
                      <Pressable
                        key={name}
                        onPress={() => toggleDraftRepeatDay(i, day)}
                        accessibilityLabel={`Repeat on ${WEEKDAYS_FULL[day]}`}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: on }}
                        style={{
                          minWidth: 48,
                          height: 48,
                          borderRadius: 24,
                          backgroundColor: on ? colors.navy : colors.white,
                          borderWidth: 1,
                          borderColor: on ? colors.navy : colors.line,
                          alignItems: 'center',
                          justifyContent: 'center',
                          paddingHorizontal: 10,
                          marginRight: 8,
                          marginBottom: 8,
                        }}
                      >
                        <Text style={{ fontSize: 13, fontWeight: '600', color: on ? colors.white : colors.ink }}>
                          {on ? '✓ ' : ''}{name}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                {longWarning ? <Text style={warningText}>{longWarning}</Text> : null}
                <View style={{ marginTop: 12 }}>
                  <PrimaryButton
                    title={savingIndex === i ? 'Saving…' : 'Save this event'}
                    onPress={() => void saveDraft(d, i)}
                    disabled={savingIndex !== null}
                  />
                </View>
                {/* S16: discarding removes only this draft. */}
                <Pressable
                  onPress={() => setDrafts((prev) => prev.filter((x) => x.id !== d.id))}
                  accessibilityRole="button"
                  accessibilityLabel={`Discard draft ${d.title || 'untitled'}`}
                  style={({ pressed }) => ({ marginTop: 12, alignItems: 'center', opacity: pressed ? 0.7 : 1 })}
                >
                  <Text style={{ fontSize: 13, fontWeight: '600', color: colors.danger }}>
                    Discard this draft
                  </Text>
                </Pressable>
              </View>
              );
            })}
          </View>
        )}

        {/* how it works */}
        <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink, marginTop: 20, marginBottom: 12 }}>
          How it works
        </Text>
        {STEPS.map((s, i) => (
          <View key={s} style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 12 }}>
            <View
              style={{
                width: 26,
                height: 26,
                borderRadius: 13,
                backgroundColor: colors.chipBg,
                alignItems: 'center',
                justifyContent: 'center',
                marginRight: 12,
              }}
            >
              <Text style={{ fontSize: 13, fontWeight: '700', color: colors.navy }}>{i + 1}</Text>
            </View>
            <Text style={{ fontSize: 14, color: colors.ink, flex: 1 }}>{s}</Text>
          </View>
        ))}
        <Text style={{ fontSize: 13, color: colors.muted, textAlign: 'center', marginTop: 16 }}>
          No account needed · Works offline — photo reading needs internet
        </Text>
      </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const field = {
  backgroundColor: colors.bg,
  borderRadius: radius.sm,
  borderWidth: 1,
  borderColor: colors.border,
  paddingHorizontal: 12,
  paddingVertical: 10,
  fontSize: 15,
  color: colors.ink,
  marginTop: 4,
} as const;

/** Red border on a field whose inline error is showing (D13). */
const errorField = { borderColor: colors.danger, borderWidth: 1 } as const;

/** Inline field error text (D13). */
const errorText = { fontSize: 13, color: colors.danger, marginTop: 4 } as const;

/** Non-blocking duration warning text (R7 W5) — amber, not red: the
 * draft still saves, the warning only asks the user to double-check. */
const warningText = { fontSize: 13, color: colors.amberDark, marginTop: 4 } as const;
