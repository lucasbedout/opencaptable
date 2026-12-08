"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, ArchiveRestore, FileText, Info, Link2, Loader2, RefreshCw, Upload, X } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { createClient } from "@/lib/supabase/client";
import type { DbDocument, DbDocumentLink, DocumentFolder } from "@/lib/database.types";

type MemberOption = { id: string; email: string; full_name: string | null };
type AccountOption = { id: string; accountNumber: number; displayName: string };
import { DOCUMENT_FOLDERS, FOLDER_HINTS, FOLDER_LABELS, formatBytes } from "@/lib/documents";
import { actorLabel, viaLabel } from "@/lib/activity";
import { useBrand } from "@/components/company-brand";
import { formatTimestamp } from "@/lib/date-only";

interface GrantOption {
  id: string;
  shares: number;
  equityType: string;
  grantReference: string | null;
  user: { id: string; fullName: string | null; email: string } | null;
}

const BUCKET = "equity-documents";
const inputCls = "w-full rounded-md border border-input bg-background px-3 py-2 text-sm";

export function DocumentsPanel({
  members,
  allocations,
  accounts = [],
  isOwner = false,
  onChanged,
}: {
  members: MemberOption[];
  allocations: GrantOption[];
  /** Shareholder accounts of the register. A link to an account is for admins only. */
  accounts?: AccountOption[];
  /** Only the owner archives and restores documents. */
  isOwner?: boolean;
  /** Called after an upload, a link change or an archive, so other views can reload. */
  onChanged?: () => void;
}) {
  const { locale } = useBrand();
  const [docs, setDocs] = useState<DbDocument[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [archivedCount, setArchivedCount] = useState(0);
  const [archiving, setArchiving] = useState<{ doc: DbDocument; action: "archive" | "unarchive" } | null>(null);
  const [links, setLinks] = useState<DbDocumentLink[]>([]);
  const [folder, setFolder] = useState<DocumentFolder | "all">("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Upload form
  const [file, setFile] = useState<File | null>(null);
  const [upFolder, setUpFolder] = useState<DocumentFolder>("grant_letters");
  const [title, setTitle] = useState("");
  const [linkTarget, setLinkTarget] = useState("");
  const [replacing, setReplacing] = useState<DbDocument | null>(null);
  const [showUpload, setShowUpload] = useState(false);
  const [linkingDoc, setLinkingDoc] = useState<string | null>(null);
  const [linkChoice, setLinkChoice] = useState("");
  const [fileKey, setFileKey] = useState(0);

  const peopleById = useMemo(() => Object.fromEntries(members.map((m) => [m.id, m.full_name || m.email])), [members]);
  const accountsById = useMemo(() => Object.fromEntries(accounts.map((a) => [a.id, a])), [accounts]);
  const grantLabel = useCallback(
    (id: string) => {
      const g = allocations.find((a) => a.id === id);
      if (!g) return "a grant";
      return `${g.user?.fullName || g.user?.email || "?"}: ${g.shares.toLocaleString("en-US")} ${g.equityType}${g.grantReference ? ` (${g.grantReference})` : ""}`;
    },
    [allocations]
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/admin/documents${showArchived ? "?archived=1" : ""}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Failed to load");
      setDocs(d.documents);
      setLinks(d.links);
      setArchivedCount(d.archivedCount ?? 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, [showArchived]);

  useEffect(() => {
    load();
  }, [load]);

  const setArchived = async () => {
    if (!archiving) return;
    setBusy(true);
    setError(null);
    try {
      await post({ action: archiving.action, documentId: archiving.doc.id });
      setArchiving(null);
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
      setArchiving(null);
    } finally {
      setBusy(false);
    }
  };

  const targetBody = (choice: string) => {
    if (choice.startsWith("p:")) return { profileId: choice.slice(2) };
    if (choice.startsWith("g:")) return { allocationId: choice.slice(2) };
    if (choice.startsWith("a:")) return { shareholderAccountId: choice.slice(2) };
    return null;
  };

  const post = async (body: Record<string, unknown>) => {
    const r = await fetch("/api/admin/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "Failed");
    return d;
  };

  const upload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const targetFolder = replacing ? replacing.folder : upFolder;
      // 1. Signed upload URL, 2. the browser sends the file straight to Storage, 3. the server
      // re-reads it, checks the type, hashes it and registers it.
      const prep = await post({ action: "prepare", folder: targetFolder, fileName: file.name });
      const { error: upErr } = await createClient().storage.from(BUCKET).uploadToSignedUrl(prep.path, prep.token, file, {
        contentType: file.type || undefined,
      });
      if (upErr) throw new Error(upErr.message);
      await post({
        action: "finalize",
        path: prep.path,
        folder: targetFolder,
        fileName: file.name,
        title: title || (replacing ? replacing.title : undefined),
        replacesId: replacing?.id ?? null,
        link: replacing ? null : targetBody(linkTarget),
      });
      setFile(null);
      setTitle("");
      setLinkTarget("");
      setReplacing(null);
      setShowUpload(false);
      setFileKey((k) => k + 1);
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  };

  const addLink = async (documentId: string) => {
    const t = targetBody(linkChoice);
    if (!t) return;
    setBusy(true);
    try {
      await post({ action: "link", documentId, ...t });
      setLinkingDoc(null);
      setLinkChoice("");
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  const unlink = async (linkId: string) => {
    if (!confirm("Remove this link? The holder will no longer see this document.")) return;
    setBusy(true);
    try {
      await post({ action: "unlink", linkId });
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  const targetOptions = (
    <>
      <optgroup label="Person (sees it)">
        {members.map((m) => (
          <option key={m.id} value={`p:${m.id}`}>
            {m.full_name || m.email}
          </option>
        ))}
      </optgroup>
      <optgroup label="Grant (holder sees it)">
        {allocations.map((a) => (
          <option key={a.id} value={`g:${a.id}`}>
            {grantLabel(a.id)}
          </option>
        ))}
      </optgroup>
      {accounts.length > 0 && (
        <optgroup label="Shareholder account (admins only)">
          {accounts.map((a) => (
            <option key={a.id} value={`a:${a.id}`}>
              Account {a.accountNumber}: {a.displayName}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );

  const shown = docs.filter((d) => folder === "all" || d.folder === folder);

  const uploadOpen = showUpload || !!replacing;
  const closeUpload = () => {
    setReplacing(null);
    setShowUpload(false);
  };

  return (
    <div className="space-y-6">
      {uploadOpen && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-1.5">
              {replacing ? `New version of "${replacing.title}"` : "Upload document"}
              <span
                title="PDF, PNG, JPEG, DOCX or XLSX, up to 25 MB. Admins see every document; a holder sees only those linked to them."
                aria-label="PDF, PNG, JPEG, DOCX or XLSX, up to 25 MB. Admins see every document; a holder sees only those linked to them."
                className="text-muted-foreground"
              >
                <Info className="h-3.5 w-3.5" />
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={upload} className="grid gap-3 md:grid-cols-2">
              <div className="md:col-span-2">
                <input
                  key={fileKey}
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  className="text-sm"
                  required
                />
              </div>
              {!replacing && (
                <div>
                  <label className="text-xs font-medium text-muted-foreground">Folder</label>
                  <select className={`mt-1 ${inputCls}`} value={upFolder} onChange={(e) => setUpFolder(e.target.value as DocumentFolder)}>
                    {DOCUMENT_FOLDERS.map((f) => (
                      <option key={f} value={f} title={FOLDER_HINTS[f]}>
                        {FOLDER_LABELS[f]}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="text-xs font-medium text-muted-foreground">Title</label>
                <input className={`mt-1 ${inputCls}`} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={file?.name ?? "Grant letter, March 2026"} />
              </div>
              {!replacing && (
                <div className="md:col-span-2">
                  <label className="text-xs font-medium text-muted-foreground">Link to</label>
                  <select className={`mt-1 ${inputCls}`} value={linkTarget} onChange={(e) => setLinkTarget(e.target.value)}>
                    <option value="">No one</option>
                    {targetOptions}
                  </select>
                </div>
              )}
              <div className="md:col-span-2 flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={closeUpload}>
                  Cancel
                </Button>
                <Button type="submit" disabled={busy || !file}>
                  {busy ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Upload className="h-4 w-4 mr-2" />}
                  {replacing ? "Upload new version" : "Upload"}
                </Button>
              </div>
            </form>
            {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-3">
            <CardTitle>Documents</CardTitle>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
                Show archived{archivedCount ? ` (${archivedCount})` : ""}
              </label>
              {!uploadOpen && (
                <Button size="sm" onClick={() => setShowUpload(true)}>
                  <Upload className="h-4 w-4 mr-2" />
                  Upload document
                </Button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5 pt-2">
            {(["all", ...DOCUMENT_FOLDERS] as const).map((f) => (
              <Button key={f} size="sm" variant={folder === f ? "default" : "outline"} onClick={() => setFolder(f)}>
                {f === "all" ? "All" : FOLDER_LABELS[f]}
                <span className="ml-1.5 text-xs opacity-70">{f === "all" ? docs.length : docs.filter((d) => d.folder === f).length}</span>
              </Button>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : shown.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">No documents</p>
          ) : (
            <ul className="divide-y divide-border">
              {shown.map((d) => {
                const mine = links.filter((l) => l.document_id === d.id);
                return (
                  <li key={d.id} className={`py-3 ${d.archived_at ? "opacity-60" : ""}`}>
                    <div className="flex items-start gap-3">
                      <FileText className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                      <div className="flex-1 min-w-0">
                        <a href={`/api/documents/${d.id}`} target="_blank" rel="noreferrer" className="text-sm font-medium hover:underline">
                          {d.title}
                        </a>
                        {d.archived_at && (
                          <span
                            title={`Hidden from holders${d.archived_by ? `. Archived by ${actorLabel(d.archived_by)}` : ""}`}
                            className="ml-2 inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
                          >
                            Archived {formatTimestamp(d.archived_at, locale)}
                          </span>
                        )}
                        <p className="text-xs text-muted-foreground">
                          {FOLDER_LABELS[d.folder]} · {d.file_name} · {formatBytes(d.size_bytes)} · uploaded by {actorLabel(d.created_by)}{" "}
                          {viaLabel(d.changed_via) ?? ""} · {formatTimestamp(d.created_at, locale)}
                          {d.replaces_id ? " · new version" : ""}
                        </p>
                        <div className="flex flex-wrap gap-1.5 mt-1.5">
                          {mine.length === 0 && <span className="text-xs text-muted-foreground">Admins only</span>}
                          {mine.map((l) => (
                            <span key={l.id} className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs">
                              {l.profile_id
                                ? peopleById[l.profile_id] ?? "Person"
                                : l.allocation_id
                                  ? grantLabel(l.allocation_id)
                                  : l.shareholder_account_id
                                    ? accountsById[l.shareholder_account_id]
                                      ? `Account ${accountsById[l.shareholder_account_id].accountNumber}: ${accountsById[l.shareholder_account_id].displayName}`
                                      : "Shareholder account"
                                    : "Company fact"}
                              <button aria-label="Remove link" onClick={() => unlink(l.id)} className="hover:text-destructive">
                                <X className="h-3 w-3" />
                              </button>
                            </span>
                          ))}
                        </div>
                        {linkingDoc === d.id && (
                          <div className="flex gap-2 mt-2">
                            <select className={inputCls} value={linkChoice} onChange={(e) => setLinkChoice(e.target.value)}>
                              <option value="">Link to</option>
                              {targetOptions}
                            </select>
                            <Button size="sm" disabled={!linkChoice || busy} onClick={() => addLink(d.id)}>
                              Link
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => setLinkingDoc(null)}>
                              Cancel
                            </Button>
                          </div>
                        )}
                      </div>
                      <div className="flex gap-1 shrink-0">
                        {!d.archived_at && (
                          <>
                            <Button size="sm" variant="ghost" title="Link to a person, a grant or an account" onClick={() => setLinkingDoc(d.id)}>
                              <Link2 className="h-4 w-4" />
                            </Button>
                            <Button size="sm" variant="ghost" title="Upload a new version" onClick={() => { setReplacing(d); window.scrollTo({ top: 0, behavior: "smooth" }); }}>
                              <RefreshCw className="h-4 w-4" />
                            </Button>
                          </>
                        )}
                        {isOwner && (
                          <Button
                            size="sm"
                            variant="ghost"
                            title={d.archived_at ? "Restore from the archive" : "Archive (hide from holders, keep the file)"}
                            aria-label={d.archived_at ? `Restore ${d.title}` : `Archive ${d.title}`}
                            onClick={() => setArchiving({ doc: d, action: d.archived_at ? "unarchive" : "archive" })}
                          >
                            {d.archived_at ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
                          </Button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={!!archiving}
        title={archiving?.action === "archive" ? "Archive this document?" : "Restore this document?"}
        confirmLabel={archiving?.action === "archive" ? "Archive" : "Restore"}
        destructive={archiving?.action === "archive"}
        busy={busy}
        onCancel={() => setArchiving(null)}
        onConfirm={setArchived}
      >
        {archiving && (
          <>
            <p className="font-medium text-foreground">{archiving.doc.title}</p>
            <p className="mt-2">
              {archiving.action === "archive"
                ? "Holders stop seeing it at once, and it leaves the default list. Nothing is deleted: the file and its history stay, and you can restore it."
                : "It comes back in the list, and holders it is linked to see it again."}
            </p>
          </>
        )}
      </ConfirmDialog>
    </div>
  );
}
