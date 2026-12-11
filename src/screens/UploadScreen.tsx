import { useState } from 'react';
import { Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import type { ParsedEvent, ScheduleEvent } from '../lib/types';
import { newAlarm, newEventId } from '../lib/types';
import { validateEventInput } from '../lib/validateEvent';
import { toLocalIsoDate } from '../lib/dates';
import { parseScheduleText } from '../lib/parseSchedule';
import PrimaryButton from '../components/PrimaryButton';
import { colors, radius, shadow, spacing } from '../theme';

type Props = {
  onBack: () => void;
  onSave: (event: ScheduleEvent) => Promise<boolean>;
};

type Draft = {
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  location: string;
  repeatWeekdays: number[];
};

const todayIso = () => new Date().toISOString().slice(0, 10);

const STEPS = [
  'Upload a photo, screenshot, PDF or text',
  'The app reads the date & time for you',
  'Your alarm is set automatically',
];

export default function UploadScreen({ onBack, onSave }: Props) {
  const [text, setText] = useState('');
  const [showTextInput, setShowTextInput] = useState(false);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [attached, setAttached] = useState<string | null>(null);
  const [parseFailed, setParseFailed] = useState(false);
  const [savingIndex, setSavingIndex] = useState<number | null>(null);

  const pickImage = async (fromCamera: boolean) => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (perm.status !== 'granted') {
        Alert.alert('Permission needed', 'Allow photo access so you can pick your schedule.');
        return;
      }
      const result = fromCamera
        ? await ImagePicker.launchCameraAsync({ quality: 1 })
        : await ImagePicker.launchImageLibraryAsync({ quality: 1 });
      if (!result.canceled && result.assets?.[0]?.uri) {
        setAttached(result.assets[0].uri);
        Alert.alert(
          'Photo attached',
          'Photo text reading (OCR) is not wired up in this build yet — paste or type the schedule text below and the app will read the date and time.',
        );
        setShowTextInput(true);
      }
    } catch {
      Alert.alert('Could not open the picker', 'Try pasting the schedule as text instead.');
      setShowTextInput(true);
    }
  };

  const pickPdf = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
      if (!result.canceled && result.assets?.[0]?.uri) {
        setAttached(result.assets[0].uri);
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

  const readText = () => {
    if (!text.trim()) {
      Alert.alert('Nothing to read', 'Paste or type your schedule first.');
      return;
    }
    const found = parseScheduleText(text);
    const list: ParsedEvent[] = Array.isArray(found) ? found : [found];
    if (list.length === 0) {
      setParseFailed(true);
      setDrafts([{ title: '', date: todayIso(), startTime: '08:00', endTime: '09:00', location: '', repeatWeekdays: [] }]);
      return;
    }
    setParseFailed(false);
    setDrafts(
      list.map((p) => ({
        title: p.title ?? '',
        date: p.date ?? todayIso(),
        startTime: p.startTime ?? '08:00',
        endTime: p.endTime ?? '09:00',
        location: p.location ?? '',
        repeatWeekdays: p.repeatWeekdays ?? [],
      })),
    );
  };

  const saveDraft = async (draft: Draft, index: number) => {
    const errors = validateEventInput({
      title: draft.title,
      date: draft.date,
      startTime: draft.startTime,
      endTime: draft.endTime,
    });
    if (errors.length > 0) {
      Alert.alert('Check the event', errors[0]);
      return;
    }
    if (savingIndex !== null) return;
    setSavingIndex(index);
    try {
      const event: ScheduleEvent = {
        id: newEventId(),
        title: draft.title.trim(),
        date: draft.date,
        startTime: draft.startTime,
        endTime: draft.endTime,
        location: draft.location.trim(),
        repeatWeekdays: draft.repeatWeekdays,
        alarms: [newAlarm(120), newAlarm(30)],
        sourceText: text.trim() || undefined,
        createdAt: new Date().toISOString(),
      };
      // Keep the draft when the save fails (R3-W16) — the user can
      // retry from the same draft instead of retyping it.
      if (await onSave(event)) {
        setDrafts((prev) => prev.filter((_, i) => i !== index));
      }
    } finally {
      setSavingIndex(null);
    }
  };

  const updateDraft = (index: number, patch: Partial<Draft>) =>
    setDrafts((prev) => prev.map((d, i) => (i === index ? { ...d, ...patch } : d)));

  const options: { label: string; sub: string; onPress: () => void }[] = [
    { label: 'Photo', sub: 'Camera or gallery', onPress: () => pickImage(true) },
    { label: 'Screenshot', sub: 'From your gallery', onPress: () => pickImage(false) },
    { label: 'PDF', sub: 'Class schedule PDF', onPress: pickPdf },
    { label: 'Text', sub: 'Paste or type it', onPress: () => setShowTextInput(true) },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 32 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Pressable onPress={onBack} hitSlop={12} style={{ paddingRight: 12 }}>
            <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>{'< '}</Text>
          </Pressable>
          <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>Add schedule</Text>
        </View>
        <Text style={{ fontSize: 15, color: colors.muted, marginTop: 8, lineHeight: 21 }}>
          Upload your schedule and the app reads the date and time for you.
        </Text>

        {/* drop zone */}
        <Pressable
          onPress={() => pickImage(false)}
          style={{
            backgroundColor: colors.card,
            borderRadius: radius.lg,
            borderWidth: 2,
            borderColor: colors.navy,
            borderStyle: 'dashed',
            height: 180,
            alignItems: 'center',
            justifyContent: 'center',
            marginTop: 20,
          }}
        >
          <Text style={{ fontSize: 30, fontWeight: '700', color: colors.navy }}>+</Text>
          <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink, marginTop: 8 }}>Tap to upload</Text>
          <Text style={{ fontSize: 13, color: colors.muted, marginTop: 4 }}>Photo, screenshot, PDF or text</Text>
        </Pressable>
        {attached && (
          <Text style={{ fontSize: 12, color: colors.muted, marginTop: 8 }} numberOfLines={1}>
            Attached: {attached}
          </Text>
        )}

        {/* option cards */}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 16 }}>
          {options.map((o) => (
            <Pressable
              key={o.label}
              onPress={o.onPress}
              style={{
                width: '48%',
                backgroundColor: colors.card,
                borderRadius: radius.lg,
                borderWidth: 1,
                borderColor: colors.border,
                padding: 16,
                marginBottom: 12,
                minHeight: 72,
                ...shadow,
              }}
            >
              <Text style={{ fontSize: 14, fontWeight: '600', color: colors.ink }}>{o.label}</Text>
              <Text style={{ fontSize: 11, color: colors.muted, marginTop: 4 }}>{o.sub}</Text>
            </Pressable>
          ))}
        </View>

        {/* text input */}
        {showTextInput && (
          <View style={{ marginTop: 4 }}>
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder="Paste your schedule here, e.g. IAS 301 Lab, Fri Dec 11, 8:00–10:00 AM, Room 204"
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

        {/* "We found:" preview — editable before saving */}
        {drafts.length > 0 && (
          <View style={{ marginTop: 20 }}>
            <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink, marginBottom: 12 }}>
              {parseFailed ? 'We could not find a date or time — fill it in:' : 'We found:'}
            </Text>
            {drafts.map((d, i) => (
              <View
                key={i}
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
                <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted }}>TITLE</Text>
                <TextInput
                  value={d.title}
                  onChangeText={(v) => updateDraft(i, { title: v })}
                  placeholder="Event title"
                  placeholderTextColor={colors.muted}
                  style={field}
                />
                <View style={{ flexDirection: 'row', marginTop: 12 }}>
                  <View style={{ flex: 1, marginRight: 8 }}>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted }}>DATE</Text>
                    <TextInput
                      value={d.date}
                      onChangeText={(v) => updateDraft(i, { date: v })}
                      placeholder={toLocalIsoDate(new Date())}
                      placeholderTextColor={colors.muted}
                      keyboardType="numbers-and-punctuation"
                      style={field}
                    />
                  </View>
                  <View style={{ flex: 1, marginRight: 8 }}>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted }}>START</Text>
                    <TextInput
                      value={d.startTime}
                      onChangeText={(v) => updateDraft(i, { startTime: v })}
                      placeholder="08:00"
                      placeholderTextColor={colors.muted}
                      keyboardType="numbers-and-punctuation"
                      style={field}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted }}>END</Text>
                    <TextInput
                      value={d.endTime}
                      onChangeText={(v) => updateDraft(i, { endTime: v })}
                      placeholder="10:00"
                      placeholderTextColor={colors.muted}
                      keyboardType="numbers-and-punctuation"
                      style={field}
                    />
                  </View>
                </View>
                <View style={{ marginTop: 12 }}>
                  <PrimaryButton
                    title={savingIndex === i ? 'Saving…' : 'Save this event'}
                    onPress={() => void saveDraft(d, i)}
                    disabled={savingIndex !== null}
                  />
                </View>
              </View>
            ))}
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
        <Text style={{ fontSize: 12, color: colors.muted, textAlign: 'center', marginTop: 16 }}>
          No account needed · Works offline
        </Text>
      </ScrollView>
    </View>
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
