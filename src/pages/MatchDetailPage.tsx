import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useMatchDetail } from "@/hooks/useMatchDetail";
import { useSettings } from "@/hooks/useSettings";
import { useUpdateMatch } from "@/hooks/useUpdateMatch";
import { useDeleteMatch } from "@/hooks/useDeleteMatch";
import { useSetMatchMood } from "@/hooks/useSetMatchMood";
import { useUIStore } from "@/stores/uiStore";
import { MoodPicker } from "@/components/mood/MoodPicker";
import { TagInput } from "@/components/ui/TagInput";
import { moodLabelKey } from "@/lib/moods";
import { MoodFace } from "@/components/mood/MoodFace";
import { MatchHeader } from "@/components/match-detail/MatchHeader";
import { MatchInfoPanel } from "@/components/match-detail/MatchInfoPanel";
import { MatchOriginNote } from "@/components/match-detail/MatchOriginNote";
import { TeamRoster } from "@/components/match-detail/TeamRoster";
import { ScoreTimeline } from "@/components/match-detail/ScoreTimeline";
import { PlayerStatsTable } from "@/components/match-detail/PlayerStatsTable";
import { DrivingTable } from "@/components/match-detail/DrivingTable";
import { FieldMap } from "@/components/match-detail/FieldMap";
import { GoalDetail } from "@/components/match-detail/GoalDetail";
import { ShareModal } from "@/components/share/ShareModal";
import { PageContainer } from "@/components/layout/PageContainer";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { matchCard, shareIdentity } from "@/lib/share/build";
import { getAdjacentMatches } from "@/lib/api";
import { Gamepad2, ArrowLeft, Pencil, Share2, Trash2, ChevronLeft, ChevronRight } from "lucide-react";

export function MatchDetailPage() {
  const { t, i18n } = useTranslation(["matchDetail", "history", "common", "mood", "share"]);
  const { matchId } = useParams<{ matchId: string }>();
  const navigate = useNavigate();
  const id = Number(matchId);
  const { data, isLoading, isError, error, refetch } = useMatchDetail(id);
  const { data: settings } = useSettings();
  const [shareOpen, setShareOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editMatchType, setEditMatchType] = useState("");
  const [editPlaylist, setEditPlaylist] = useState("");
  const [editMood, setEditMood] = useState<string | null>(null);
  const [editNotes, setEditNotes] = useState("");
  const [editTags, setEditTags] = useState<string[]>([]);
  const [editError, setEditError] = useState<string | null>(null);
  const [neighbors, setNeighbors] = useState<{
    prevId: number | null;
    nextId: number | null;
  }>({ prevId: null, nextId: null });
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const updateMutation = useUpdateMatch();
  const deleteMutation = useDeleteMatch();
  const moodMutation = useSetMatchMood();
  const addToast = useUIStore((state) => state.addToast);

  useEffect(() => {
    let cancelled = false;
    getAdjacentMatches(id)
      .then((result) => {
        if (!cancelled) setNeighbors(result);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [id]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "[") {
        event.preventDefault();
        navigate(`/history/${neighbors.prevId ?? id}`);
      } else if (event.key === "]") {
        event.preventDefault();
        navigate(`/history/${neighbors.nextId ?? id}`);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [id, navigate, neighbors.nextId, neighbors.prevId]);

  useEffect(() => {
    if (editing && data) {
      setEditMatchType(data.matchType ?? "");
      setEditPlaylist(data.playlist ?? "");
      setEditMood(data.mood ?? null);
      setEditNotes(data.notes ?? "");
      setEditTags(data.tags ?? []);
      setEditError(null);
    }
  }, [editing, data]);

  if (isLoading) {
    return (
      <PageContainer>
        <div className="mb-4">
          <Skeleton className="h-8 w-32" />
        </div>
        <Skeleton className="mb-6 h-48 w-full" />
        <div className="grid gap-6 lg:grid-cols-2">
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
        <div className="mt-6">
          <Skeleton className="h-80 w-full" />
        </div>
      </PageContainer>
    );
  }

  if (isError || !data) {
    // Show what actually failed rather than a blanket "not found" — a command
    // error and a genuinely missing match need different fixes.
    const reason = isError && error instanceof Error ? error.message : null;

    return (
      <PageContainer>
        <EmptyState
          icon={Gamepad2}
          title={t("matchDetail:page.notFoundTitle")}
          description={reason ?? t("matchDetail:page.notFoundDescription")}
          actionLabel={t("matchDetail:page.backToHistory")}
          onAction={() => navigate("/history")}
        />
        {isError && (
          <div className="mt-4 flex justify-center">
            <Button variant="secondary" onClick={() => void refetch()}>
              {t("common:buttons.retry")}
            </Button>
          </div>
        )}
      </PageContainer>
    );
  }

  if (data.players.length === 0 && data.events.length === 0) {
    return (
      <PageContainer>
        <Button
          variant="ghost"
          leftIcon={ArrowLeft}
          onClick={() => navigate("/history")}
          className="mb-4"
        >
          {t("matchDetail:page.backToHistory")}
        </Button>
        <EmptyState
          icon={Gamepad2}
          title={t("matchDetail:page.noDataTitle")}
          description={t("matchDetail:page.noDataDescription")}
        />
      </PageContainer>
    );
  }

  const { ids: localIds } = shareIdentity(settings, "");
  const hasGoals = data.goals.length > 0;
  const goalsExist = data.events.some((e) => e.type === "GoalScored");

  const matchTypeOptions: { value: string; label: string }[] = [
    { value: "ranked", label: t("history:matchTypes.ranked") },
    { value: "casual", label: t("history:matchTypes.casual") },
    { value: "tournament", label: t("history:matchTypes.tournament") },
    { value: "other", label: t("history:matchTypes.other") },
    { value: "training", label: t("history:results.training") },
  ];

  const playlistOptions: { value: string; label: string }[] = [
    { value: "Duel", label: t("history:playlists.duel") },
    { value: "Doubles", label: t("history:playlists.doubles") },
    { value: "Standard", label: t("history:playlists.standard") },
    { value: "Chaos", label: t("history:playlists.chaos") },
    { value: "Other", label: t("history:playlists.other") },
  ];

  const saveEdit = async () => {
    setEditError(null);
    try {
      await updateMutation.mutateAsync({
        matchId: id,
        data: {
          matchType: editMatchType || null,
          playlist: editPlaylist || null,
          notes: editNotes.trim() ? editNotes.trim() : null,
          tags: editTags,
        },
      });
      await moodMutation.mutateAsync({ matchId: id, mood: editMood });
      setEditing(false);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
    }
  };

  const confirmDelete = () => {
    setDeleteError(null);
    deleteMutation.mutate(id, {
      onSuccess: () => {
        setDeleting(false);
        addToast({ type: "success", title: t("matchDetail:page.deleteSuccess") });
        navigate("/history");
      },
      onError: (error) => {
        const message = error instanceof Error ? error.message : String(error);
        setDeleteError(message);
        addToast({
          type: "error",
          title: t("matchDetail:page.deleteError"),
          message,
        });
      },
    });
  };

  return (
    <PageContainer>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            leftIcon={ArrowLeft}
            onClick={() => navigate("/history")}
          >
            {t("matchDetail:page.backToHistory")}
          </Button>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!neighbors.prevId}
              onClick={() =>
                neighbors.prevId && navigate(`/history/${neighbors.prevId}`)
              }
              aria-label={t("matchDetail:page.previousMatch", {
                defaultValue: "Partida anterior",
              })}
              title={`${t("matchDetail:page.previousMatch", {
                defaultValue: "Partida anterior",
              })} ([)`}
              className="flex h-8 w-8 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              disabled={!neighbors.nextId}
              onClick={() =>
                neighbors.nextId && navigate(`/history/${neighbors.nextId}`)
              }
              aria-label={t("matchDetail:page.nextMatch", {
                defaultValue: "Partida siguiente",
              })}
              title={`${t("matchDetail:page.nextMatch", {
                defaultValue: "Partida siguiente",
              })} (])`}
              className="flex h-8 w-8 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            leftIcon={Pencil}
            onClick={() => setEditing(true)}
            size="sm"
          >
            {t("matchDetail:page.editMatch")}
          </Button>
          <Button
            variant="ghost"
            leftIcon={Trash2}
            onClick={() => {
              setDeleteError(null);
              setDeleting(true);
            }}
            size="sm"
            className="text-accent-danger hover:bg-accent-danger-subtle hover:text-accent-danger"
          >
            {t("matchDetail:page.deleteMatch")}
          </Button>
          <Button
            variant="secondary"
            leftIcon={Share2}
            onClick={() => setShareOpen(true)}
            size="sm"
          >
            {t("common:buttons.share")}
          </Button>
        </div>
      </div>

      {/* Share modal */}
      <ShareModal
        isOpen={shareOpen}
        onClose={() => setShareOpen(false)}
        card={
          shareOpen
            ? matchCard(data, shareIdentity(settings, t("common:self")), t, i18n.language)
            : null
        }
      />

      {/* Edit modal */}
      <Modal
        isOpen={editing}
        onClose={() => setEditing(false)}
        title={t("history:modals.edit.title")}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setEditing(false)}>
              {t("common:buttons.cancel")}
            </Button>
            <Button variant="primary" onClick={saveEdit} isLoading={updateMutation.isPending || moodMutation.isPending}>
              {t("common:buttons.save")}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-text-secondary">{t("history:modals.edit.matchTypeLabel")}</label>
            <Select
              value={editMatchType || ""}
              onChange={(val) => setEditMatchType(val)}
              options={[{ value: "", label: "—" }, ...matchTypeOptions]}
              className="w-full"
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-text-secondary">{t("history:modals.edit.playlistLabel")}</label>
            <Select
              value={editPlaylist || ""}
              onChange={(val) => setEditPlaylist(val)}
              options={[{ value: "", label: "—" }, ...playlistOptions]}
              className="w-full"
            />
          </div>
          <div>
            <label className="mb-2 block text-sm font-medium text-text-secondary">{t("mood:editLabel")}</label>
            <MoodPicker value={editMood} onChange={setEditMood} size="sm" />
          </div>
          <div>
            <label
              htmlFor="detail-notes"
              className="mb-1 block text-sm font-medium text-text-secondary"
            >
              {t("history:modals.edit.notesLabel", { defaultValue: "Notas" })}
            </label>
            <textarea
              id="detail-notes"
              rows={3}
              value={editNotes}
              onChange={(event) => setEditNotes(event.target.value)}
              placeholder={t("history:modals.edit.notesPlaceholder", {
                defaultValue: "¿Qué querés recordar de esta partida?",
              })}
              className="w-full resize-none rounded-lg border border-border-subtle bg-bg-panel px-3 py-2 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent-primary focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-text-secondary">
              {t("history:modals.edit.tagsLabel", { defaultValue: "Etiquetas" })}
            </label>
            <TagInput
              value={editTags}
              onChange={setEditTags}
              placeholder={t("history:modals.edit.tagsPlaceholder", {
                defaultValue: "torneo, ranked, con amigos…",
              })}
            />
          </div>
          {editError && (
            <p className="text-xs text-accent-danger">{editError}</p>
          )}
        </div>
      </Modal>

      {/* Delete confirmation modal */}
      <Modal
        isOpen={deleting}
        onClose={() => setDeleting(false)}
        title={t("history:modals.delete.title")}
        description={t("history:modals.delete.description")}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeleting(false)}>
              {t("common:buttons.cancel")}
            </Button>
            <Button variant="danger" onClick={confirmDelete} isLoading={deleteMutation.isPending}>
              {t("common:buttons.delete")}
            </Button>
          </div>
        }
      >
        {deleteError && (
          <p className="text-xs text-accent-danger">{deleteError}</p>
        )}
      </Modal>

      {/* Scoreboard first — it is what the page is about. */}
      <div className="animate-rise-in">
        <MatchHeader match={data} />
      </div>

      <button
        type="button"
        onClick={() => setEditing(true)}
        title={t("mood:editLabel")}
        className="flex items-center gap-2 self-start rounded-lg border border-border-subtle bg-bg-surface px-3 py-1.5 text-xs text-text-secondary transition-colors hover:border-border-default hover:text-text-primary"
      >
        <MoodFace mood={data.mood} size={18} />
        <span>{t(moodLabelKey(data.mood))}</span>
      </button>

      {(data.notes || (data.tags && data.tags.length > 0)) && (
        <section className="rounded-lg border border-border-subtle bg-bg-surface p-4">
          {data.tags && data.tags.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {data.tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-full bg-bg-elevated px-2.5 py-0.5 text-[11px] font-medium text-text-secondary"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
          {data.notes && (
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-text-secondary">
              {data.notes}
            </p>
          )}
        </section>
      )}

      {/* The two rosters share one flat surface, split by a hairline. */}
      <section className="grid divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-bg-surface lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        <TeamRoster
          players={data.players}
          teamNum={0}
          teamName={t("matchDetail:teams.blueTeam")}
          teamColorClass="blue"
          playlist={data.playlist}
        />
        <TeamRoster
          players={data.players}
          teamNum={1}
          teamName={t("matchDetail:teams.orangeTeam")}
          teamColorClass="orange"
          playlist={data.playlist}
        />
      </section>

      {/* Full comparison table. */}
      <div>
        <PlayerStatsTable players={data.players} />
      </div>

      <DrivingTable players={data.players} />

      <FieldMap
        key={data.id}
        players={data.players}
        goals={data.goals}
        arena={data.arena}
        localPlayerId={data.players.find((player) => localIds.has(player.id))?.id}
      />

      {/* Then the story of the match: goals, then the timeline. */}
      {hasGoals && <GoalDetail goals={data.goals} />}

      {goalsExist && (
        <ScoreTimeline
          events={data.events}
          team0Name={t("matchDetail:teams.blue")}
          team1Name={t("matchDetail:teams.orange")}
        />
      )}

      {/* Match metadata last — reference detail, not headline. */}
      <MatchInfoPanel match={data} />
      <MatchOriginNote matchId={data.id} />

    </PageContainer>
  );
}
