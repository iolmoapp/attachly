import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  Icon,
  Markdown,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Image, Pressable, Text, View } from "react-native";
import { getListingAssetsRpc } from "../shared/contracts";
import { attachlySettings, type QuoteButtonPosition } from "../shared/settings";
import {
  getDragTabToAttach,
  getQuoteButtonPosition,
  setAttachlyIconUri,
  setDragTabToAttach,
  setQuoteButtonPosition,
} from "./folder-registry";

const QUOTE_POSITION_OPTIONS: readonly {
  value: QuoteButtonPosition;
  label: string;
  detail: string;
}[] = [
  {
    value: "below",
    label: "Below selection",
    detail: "Default — keeps the floating desktop/web button below highlighted text (avoids mobile web browser menus)",
  },
  {
    value: "above",
    label: "Above selection",
    detail: "Anchors the floating desktop/web button above the first line of highlighted text",
  },
];

const FEATURE_BADGES = [
  { label: "@ Attached Items", detail: "Lists #1 to newest at bottom with :line & @quote-N tags" },
  { label: "Drag File Links", detail: "Drag assistant file links (including #L4 / #L10-L20) into chat" },
  { label: "Inline Grey Pills", detail: "Rounded atomic pills on desktop, web, iOS, and Android" },
  { label: "Concise @quote-N Refs", detail: "Highlight → Add to chat, tag quotes without duplicating text" },
  { label: "Drag Tabs to Attach", detail: "Optional toggle: drop session/terminal tabs as ID references" },
  { label: "Folder Add & Drag", detail: "Right-click or drag folders from Files tab (full path only)" },
] as const;

export function AttachlyShowcaseScreen({ theme, layout }: PluginSurfaceProps) {
  const fetchAssets = useRpc(getListingAssetsRpc);
  const settings = useSettings(attachlySettings);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [optimisticPos, setOptimisticPos] = useState<QuoteButtonPosition | null>(null);
  const [optimisticDragTab, setOptimisticDragTab] = useState<boolean | null>(null);

  const query = useQuery({
    queryKey: ["attachly", "listing-assets"],
    queryFn: () => fetchAssets({}),
    staleTime: 60_000,
  });

  useEffect(() => {
    if (query.data?.iconUri) {
      setAttachlyIconUri(query.data.iconUri);
    }
  }, [query.data?.iconUri]);

  const savedPosition: QuoteButtonPosition =
    settings.status === "ready" ? settings.values.quoteButtonPosition : getQuoteButtonPosition();
  const activePosition: QuoteButtonPosition = optimisticPos ?? savedPosition;

  const savedDragTab: boolean =
    settings.status === "ready" ? settings.values.dragTabToAttach : getDragTabToAttach();
  const activeDragTab: boolean = optimisticDragTab ?? savedDragTab;

  const readyQuotePos =
    settings.status === "ready" ? settings.values.quoteButtonPosition : null;
  const readyDragTab =
    settings.status === "ready" ? settings.values.dragTabToAttach : null;

  useEffect(() => {
    if (readyQuotePos !== null) {
      setQuoteButtonPosition(readyQuotePos);
      setOptimisticPos(null);
    }
  }, [readyQuotePos]);

  useEffect(() => {
    if (readyDragTab !== null) {
      setDragTabToAttach(readyDragTab);
      setOptimisticDragTab(null);
    }
  }, [readyDragTab]);

  const handleSelectQuotePosition = (next: QuoteButtonPosition) => {
    setOptimisticPos(next);
    setQuoteButtonPosition(next);
    if (settings.status === "ready") {
      void settings.save(
        { ...settings.values, quoteButtonPosition: next, dragTabToAttach: activeDragTab },
        settings.revision,
      );
    }
  };

  const handleToggleDragTabToAttach = (next: boolean) => {
    setOptimisticDragTab(next);
    setDragTabToAttach(next);
    if (settings.status === "ready") {
      void settings.save(
        { ...settings.values, quoteButtonPosition: activePosition, dragTabToAttach: next },
        settings.revision,
      );
    }
  };

  const colors = theme.colors;
  const styles = useMemo(
    () => ({
      container: {
        gap: 16,
      },
      mediaCard: {
        borderRadius: 14,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
        overflow: "hidden" as const,
      },
      imageWrap: {
        width: "100%" as const,
        aspectRatio: 16 / 9,
        backgroundColor: colors.surface0,
      },
      image: {
        width: "100%" as const,
        height: "100%" as const,
      },
      mediaFooter: {
        padding: layout.compact ? 12 : 14,
        gap: 10,
        borderTopWidth: 1,
        borderTopColor: colors.border,
      },
      tabsRow: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 8,
        flexWrap: "wrap" as const,
      },
      pills: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        flexWrap: "wrap" as const,
      },
      pill: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface2,
      },
      pillActive: {
        borderColor: colors.accent,
        backgroundColor: colors.accent,
      },
      pillText: {
        fontSize: 12,
        fontWeight: "600" as const,
        color: colors.foregroundMuted,
      },
      pillTextActive: {
        color: colors.accentForeground,
      },
      navBtns: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
      },
      navBtn: {
        width: 28,
        height: 28,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface2,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      caption: {
        fontSize: 12.5,
        lineHeight: 18,
        color: colors.foregroundMuted,
      },
      badgesGrid: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        gap: 8,
      },
      featureChip: {
        flexGrow: 1,
        minWidth: layout.compact ? 140 : 165,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
        gap: 2,
      },
      featureName: {
        fontSize: 13,
        fontWeight: "600" as const,
        color: colors.foreground,
      },
      featureDetail: {
        fontSize: 11.5,
        color: colors.foregroundMuted,
      },
      overviewPad: {
        padding: layout.compact ? 14 : 18,
      },
      settingBody: {
        padding: layout.compact ? 14 : 16,
        gap: 12,
      },
      settingHeader: {
        gap: 4,
      },
      settingTitle: {
        fontSize: theme.fontSize?.base ?? 14,
        fontWeight: "600" as const,
        color: colors.foreground,
      },
      settingDescription: {
        fontSize: theme.fontSize?.sm ?? 12.5,
        lineHeight: 18,
        color: colors.foregroundMuted,
      },
      choiceRow: {
        flexDirection: layout.compact ? ("column" as const) : ("row" as const),
        gap: 8,
      },
      choiceCard: {
        flex: 1,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface2,
        gap: 3,
      },
      choiceCardActive: {
        borderColor: colors.accent,
        backgroundColor: colors.surface1,
      },
      choiceTitleRow: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 6,
      },
      choiceLabel: {
        fontSize: 13,
        fontWeight: "600" as const,
        color: colors.foreground,
      },
      choiceDetail: {
        fontSize: 11.5,
        lineHeight: 16,
        color: colors.foregroundMuted,
      },
      saveError: {
        fontSize: 12,
        color: colors.statusDanger,
      },
      loadingBox: {
        paddingVertical: 28,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
    }),
    [colors, layout.compact, theme.fontSize],
  );

  if (query.isLoading) {
    return (
      <View style={styles.loadingBox}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }

  const data = query.data;
  const media = data?.media ?? [];
  const safeIndex = media.length > 0 ? selectedIdx % media.length : 0;
  const activeSlide = media[safeIndex];

  const stepSlide = (delta: number) => {
    if (media.length === 0) return;
    setSelectedIdx((prev) => (prev + delta + media.length) % media.length);
  };

  return (
    <View style={styles.container}>
      <SettingsSection title="Add to chat">
        <SettingsCard>
          <View style={styles.settingBody}>
            <View style={styles.settingHeader}>
              <Text style={styles.settingTitle}>Floating button placement (desktop & web)</Text>
              <Text style={styles.settingDescription}>
                Choose where the floating Add to chat button appears when you highlight message text
                on desktop and web browsers. On the native iOS and Android app, Add to chat is placed
                inside the native OS text-selection menu (Android/iOS controls whether that menu sits
                above or below the highlight).
              </Text>
            </View>
            <View style={styles.choiceRow}>
              {QUOTE_POSITION_OPTIONS.map((opt) => {
                const selected = activePosition === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    onPress={() => handleSelectQuotePosition(opt.value)}
                    style={({ pressed }) => [
                      styles.choiceCard,
                      selected ? styles.choiceCardActive : null,
                      { opacity: pressed ? 0.8 : 1 },
                    ]}
                  >
                    <View style={styles.choiceTitleRow}>
                      <Text style={styles.choiceLabel}>{opt.label}</Text>
                      {selected ? <Icon name="Check" size={14} color={colors.accent} /> : null}
                    </View>
                    <Text style={styles.choiceDetail}>{opt.detail}</Text>
                  </Pressable>
                );
              })}
            </View>
            {settings.saveError ? (
              <Text style={styles.saveError}>{settings.saveError}</Text>
            ) : null}
          </View>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Tab drag">
        <SettingsCard>
          <SettingsSwitch
            label="Drag tabs into chat to attach"
            hint="Dragging a topbar or sidebar tab onto the chat input inserts its lightweight ID reference (session/agent ID, terminal ID, browser ID, or file path). Disables Paseo's drag-to-split pane drop zone while enabled; manual Split pane (⌘\ / ⇧⌘\) and tab bar reordering still work."
            value={activeDragTab}
            onValueChange={handleToggleDragTabToAttach}
            error={settings.saveError}
          />
        </SettingsCard>
      </SettingsSection>

      {activeSlide ? (
        <SettingsSection title="Preview">
          <View style={styles.mediaCard}>
            <View style={styles.imageWrap}>
              <Image
                source={{ uri: activeSlide.uri }}
                resizeMode="contain"
                style={styles.image}
                accessibilityLabel={activeSlide.title}
              />
            </View>
            <View style={styles.mediaFooter}>
              <View style={styles.tabsRow}>
                <View style={styles.pills}>
                  {media.map((slide, idx) => {
                    const active = idx === safeIndex;
                    return (
                      <Pressable
                        key={slide.id}
                        accessibilityRole="button"
                        accessibilityLabel={`Show ${slide.title}`}
                        onPress={() => setSelectedIdx(idx)}
                        style={({ pressed }) => [
                          styles.pill,
                          active ? styles.pillActive : null,
                          { opacity: pressed ? 0.8 : 1 },
                        ]}
                      >
                        <Text
                          style={[
                            styles.pillText,
                            active ? styles.pillTextActive : null,
                          ]}
                        >
                          {slide.title}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                {media.length > 1 ? (
                  <View style={styles.navBtns}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Previous preview image"
                      onPress={() => stepSlide(-1)}
                      style={({ pressed }) => [styles.navBtn, { opacity: pressed ? 0.7 : 1 }]}
                    >
                      <Icon name="ChevronLeft" size={14} color={colors.foreground} />
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Next preview image"
                      onPress={() => stepSlide(1)}
                      style={({ pressed }) => [styles.navBtn, { opacity: pressed ? 0.7 : 1 }]}
                    >
                      <Icon name="ChevronRight" size={14} color={colors.foreground} />
                    </Pressable>
                  </View>
                ) : null}
              </View>
              <Text style={styles.caption}>{activeSlide.caption}</Text>
            </View>
          </View>
        </SettingsSection>
      ) : null}

      <SettingsSection title="Capabilities">
        <View style={styles.badgesGrid}>
          {FEATURE_BADGES.map((item) => (
            <View key={item.label} style={styles.featureChip}>
              <Text style={styles.featureName}>{item.label}</Text>
              <Text style={styles.featureDetail}>{item.detail}</Text>
            </View>
          ))}
        </View>
      </SettingsSection>

      {data?.overview ? (
        <SettingsSection title="Overview">
          <SettingsCard>
            <View style={styles.overviewPad}>
              <Markdown>{data.overview}</Markdown>
            </View>
          </SettingsCard>
        </SettingsSection>
      ) : null}
    </View>
  );
}
