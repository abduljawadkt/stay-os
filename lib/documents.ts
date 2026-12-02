// Residents' ID documents (db/migrations/023), in place of KYC and police verification. A photo is made smaller in the
// browser (at most 1600 px a side, JPEG) and a PDF is sent as it is (up to 1.5 MB). Files are fetched only to be
// opened; lists use a count per resident. Sample hostels keep showing their made-up residents' sample Aadhaar.
"use client";

import { useEffect } from "react";
import { create } from "zustand";
import { neon, errorText } from "./neon";
import { useIsSample, useSession } from "./session";
import type { Resident } from "@/data";

export const DOC_KINDS = ["aadhaar", "passport", "driving", "voter", "college", "other"] as const;
export type IdDocKind = (typeof DOC_KINDS)[number];
export interface IdDocument { id: string; kind: IdDocKind; fileName: string; mime: string; size: number; uploadedAt: string }
export const MAX_PDF_BYTES = 1_500_000;
const MAX_IMAGE_BYTES = 1_400_000;

/** Why a file can't be used: too big, or not a photo or PDF. */
export class DocFileError extends Error {
  constructor(public reason: "big" | "type") { super(reason); }
}

async function rpc<T>(fn: string, args: Record<string, unknown>) {
  const { data, error } = await neon().rpc(fn, args);
  if (error) throw new Error(errorText(error));
  return data as T;
}

export const listDocuments = (orgId: string, residentId: string) =>
  rpc<IdDocument[]>("resident_documents_list", { p_org: orgId, p_resident: residentId });
export const documentFile = (orgId: string, id: string) =>
  rpc<{ id: string; fileName: string; mime: string; data: string }>("resident_document_file", { p_org: orgId, p_id: id });

export async function addDocument(orgId: string, residentId: string, kind: IdDocKind, file: File) {
  const { mime, data } = await prepareFile(file);
  const id = await rpc<string>("add_resident_document", { p_org: orgId, p_resident: residentId, p_kind: kind, p_file_name: file.name, p_mime: mime, p_data: data });
  await loadDocCounts(orgId);
  return id;
}
export async function deleteDocument(orgId: string, id: string) {
  await rpc<null>("delete_resident_document", { p_org: orgId, p_id: id });
  await loadDocCounts(orgId);
}

function asDataUrl(file: Blob, mime: string) {
  return new Promise<string>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = String(reader.result).split(",")[1] ?? "";
      done(`data:${mime};base64,${base64}`);
    };
    reader.onerror = () => fail(new DocFileError("type"));
    reader.readAsDataURL(file);
  });
}

/** A file ready to send: a PDF as it is, a photo redrawn smaller as a JPEG. */
export async function prepareFile(file: File): Promise<{ mime: string; data: string }> {
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    if (file.size > MAX_PDF_BYTES) throw new DocFileError("big");
    return { mime: "application/pdf", data: await asDataUrl(file, "application/pdf") };
  }
  if (!file.type.startsWith("image/") && !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) throw new DocFileError("type");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((done, fail) => {
      const i = new Image();
      i.onload = () => done(i);
      i.onerror = () => fail(new DocFileError("type"));
      i.src = url;
    });
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let quality = 0.82;
    let data = canvas.toDataURL("image/jpeg", quality);
    while (data.length * 0.75 > MAX_IMAGE_BYTES && quality > 0.4) {
      quality -= 0.12;
      data = canvas.toDataURL("image/jpeg", quality);
    }
    if (data.length * 0.75 > MAX_IMAGE_BYTES) throw new DocFileError("big");
    return { mime: "image/jpeg", data };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------------------------------------------------------------------------
// How many documents each resident has, for lists, filters, the dashboard and Ask StayOS
interface Counts { orgId: string | null; counts: Record<string, number>; loaded: boolean }
export const useDocCountsStore = create<Counts>(() => ({ orgId: null, counts: {}, loaded: false }));

export async function loadDocCounts(orgId: string) {
  try {
    const counts = await rpc<Record<string, number>>("resident_document_counts", { p_org: orgId });
    useDocCountsStore.setState({ orgId, counts: counts ?? {}, loaded: true });
  } catch {
    // a list without counts says nothing about documents rather than failing
  }
}

/** Does this resident have an ID document? Sample hostels answer from their made-up residents. Null until counts load. */
export function hasDocuments(r: Resident, sample: boolean, st: Counts, orgId: string | undefined): boolean | null {
  if (sample) return r.kyc?.status === "verified" || (st.orgId === orgId ? (st.counts[r.id] ?? 0) > 0 : false);
  if (!st.loaded || st.orgId !== orgId) return null;
  return (st.counts[r.id] ?? 0) > 0;
}

/** Loads the counts for the open hostel and gives a resident → has documents check (null while loading). */
export function useHasDocuments() {
  const orgId = useSession((s) => s.org?.id);
  const sample = useIsSample();
  const st = useDocCountsStore();
  useEffect(() => {
    if (orgId && st.orgId !== orgId) loadDocCounts(orgId);
  }, [orgId, st.orgId]);
  return (r: Resident) => hasDocuments(r, sample, st, orgId);
}
