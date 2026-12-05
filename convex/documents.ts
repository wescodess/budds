import { assertStoredOrdinaryScope, hasStoredPilotScope, outsidePilotSpace } from './lib/learnV2PilotBoundary'
import { invalidateTodayAuthority } from './lib/learnV2TodayAdmission'
import { appendTodayDependencyEvent } from './lib/learnV2TodayWindow'
import { assertTeachingInputs, publishTeaching, teachingPublication, teachingUnavailable } from './lib/learnV2AssessmentLineage'
import { classifyPersonalWorkDocumentForRecord } from './lib/learnV2ArtifactLineage'
import { revokeMeasurementReports } from './lib/learnV2MeasurementRetention'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { v } from "convex/values";
import {
  mutation,
  query,
  internalMutation,
  internalQuery,
} from "./lib/pilotSpaceFunctions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { enqueueDocumentCleanup } from "./accountDeletion";
import { requireAudioOverviewOrchestrationCredential } from "./lib/audioOverviewOrchestrationAuth";
import { getOptionalAuthUserId, requireAuth } from "./lib/auth";
import { teachingSource } from './lib/learnV2HelpContract'
import { createLiveFolderChecker, getLiveFolder, isFolderAncestryLive } from "./lib/folderAncestry";

const SHA256_PATTERN = /^[a-f0-9]{64}$/;

export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireAuth(ctx);

    return await ctx.storage.generateUploadUrl();
  },
});

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/html",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export const createDocument = mutation({
  args: {
    folderId: v.id("folders"),
    filename: v.string(),
    fileId: v.id("_storage"),
    fileSize: v.number(),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);

    const folder = await getLiveFolder(ctx, userId, args.folderId);
    if (!folder) {
      throw new Error("Folder not found");
    }

    const metadata = await ctx.db.system.get(args.fileId);
    if (!metadata) throw new Error("File not found in storage");
    if (metadata.contentType && !ALLOWED_MIME_TYPES.has(metadata.contentType)) {
      throw new Error("Unsupported file type");
    }
    if (metadata.size > 52_428_800) {
      throw new Error("File exceeds 50MB limit");
    }

    const now = Date.now();
    const taskId = await ctx.db.insert("tasks", {
      userId,
      folderId: args.folderId,
      type: "document-ingestion",
      status: "pending",
      title: `Ingesting ${args.filename}`,
      progress: "Uploading to storage…",
      createdAt: now,
      updatedAt: now,
    });

    const docId = await ctx.db.insert("documents", {
      userId,
      folderId: args.folderId,
      filename: args.filename,
      fileId: args.fileId,
      status: "processing",
      fileSize: metadata.size,
      sourceType: "file",
      mimeType: metadata.contentType ?? undefined,
      taskId,
    });

    await ctx.db.patch(args.folderId, {
      documentCount: folder.documentCount + 1,
      updatedAt: Date.now(),
    });

    await ctx.scheduler.runAfter(0, internal.documentActions.ingestDocument, {
      documentId: docId,
      fileId: args.fileId,
      userId,
      folderId: args.folderId,
      filename: args.filename,
      sourceType: "file",
      mimeType: metadata.contentType ?? undefined,
      taskId,
    });

    return docId;
  },
});

export const createDocumentFromSource = mutation({
  args: {
    folderId: v.id("folders"),
    filename: v.string(),
    sourceType: v.union(v.literal("website"), v.literal("youtube")),
    sourceUrl: v.string(),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);

    const folder = await getLiveFolder(ctx, userId, args.folderId);
    if (!folder) {
      throw new Error("Folder not found");
    }

    const label = args.sourceType === "youtube" ? "YouTube video" : "website";
    const now = Date.now();
    const taskId = await ctx.db.insert("tasks", {
      userId,
      folderId: args.folderId,
      type: "document-ingestion",
      status: "pending",
      title: `Importing ${label}`,
      progress:
        args.sourceType === "youtube"
          ? "Fetching transcript…"
          : "Extracting content…",
      metadata: { sourceUrl: args.sourceUrl, sourceType: args.sourceType },
      createdAt: now,
      updatedAt: now,
    });

    const docId = await ctx.db.insert("documents", {
      userId,
      folderId: args.folderId,
      filename: args.filename,
      status: "processing",
      fileSize: 0,
      sourceType: args.sourceType,
      sourceUrl: args.sourceUrl,
      taskId,
    });

    await ctx.db.patch(args.folderId, {
      documentCount: folder.documentCount + 1,
      updatedAt: Date.now(),
    });

    await ctx.scheduler.runAfter(0, internal.documentActions.ingestDocument, {
      documentId: docId,
      userId,
      folderId: args.folderId,
      filename: args.filename,
      sourceType: args.sourceType,
      sourceUrl: args.sourceUrl,
      taskId,
    });

    return docId;
  },
});

export const createDocumentFromText = mutation({
  args: {
    folderId: v.id("folders"),
    filename: v.string(),
    text: v.string(),
    sourceUrl: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);

    const folder = await getLiveFolder(ctx, userId, args.folderId);
    if (!folder) {
      throw new Error("Folder not found");
    }

    if (!args.text.trim()) throw new Error("Text content cannot be empty");

    const now = Date.now();
    const taskId = await ctx.db.insert("tasks", {
      userId,
      folderId: args.folderId,
      type: "document-ingestion",
      status: "pending",
      title: `Ingesting ${args.filename}`,
      progress: "Preparing…",
      createdAt: now,
      updatedAt: now,
    });

    const docId = await ctx.db.insert("documents", {
      userId,
      folderId: args.folderId,
      filename: args.filename,
      status: "processing",
      fileSize: new TextEncoder().encode(args.text).length,
      sourceType: "file",
      sourceUrl: args.sourceUrl,
      mimeType: "text/markdown",
      taskId,
    });

    await ctx.db.patch(args.folderId, {
      documentCount: folder.documentCount + 1,
      updatedAt: Date.now(),
    });

    await ctx.scheduler.runAfter(0, internal.documentActions.ingestText, {
      documentId: docId,
      userId,
      folderId: args.folderId,
      filename: args.filename,
      text: args.text,
      taskId,
    });

    return docId;
  },
});

export const listDocumentsByFolder = query({
  args: { folderId: v.id("folders") },
  handler: async (ctx, args): Promise<Doc<"documents">[]> => {
    const userId = await getOptionalAuthUserId(ctx);
    if (!userId) return [];
    if (!(await getLiveFolder(ctx, userId, args.folderId))) return [];

    const documents = await ctx.db
      .query("documents")
      .withIndex("by_userId_and_folderId", (q) =>
        q.eq("userId", userId).eq("folderId", args.folderId),
      )
      .order("desc")
      .take(200);
    return documents.map(({ hasTodayAuthorities: _authority, indexingStartedAt: _indexing, ...document }) => document);
  },
});

/**
 * Upgrade an owned, legacy indexed source to the immutable identity contract
 * required by Audio Overview v2. The server computes the byte hash from the
 * authorized R2 object; this mutation revalidates ownership and object identity
 * before scheduling R2 metadata replacement and AI Search re-indexing.
 */
export const prepareAudioOverviewSourceRepair = mutation({
  args: {
    documentId: v.id("documents"),
    expectedR2Key: v.string(),
    contentHash: v.string(),
    sourceRevision: v.string(),
    orchestrationToken: v.string(),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    requireAudioOverviewOrchestrationCredential(args.orchestrationToken);

    const document = await ctx.db.get(args.documentId);
    if (!document || document.userId !== userId) {
      throw new Error("Document not found");
    }
    if (!(await getLiveFolder(ctx, userId, document.folderId))) {
      throw new Error("Document not found");
    }
    if (document.r2Key !== args.expectedR2Key) {
      throw new Error(
        "Source changed while immutable identity was being prepared",
      );
    }

    const contentHash = args.contentHash.trim().toLowerCase();
    const sourceRevision = args.sourceRevision.trim();
    if (
      !SHA256_PATTERN.test(contentHash) ||
      sourceRevision !== `sha256:${contentHash}`
    ) {
      throw new Error("Invalid immutable source identity");
    }
    if (
      document.contentHash === contentHash &&
      document.sourceRevision === sourceRevision
    ) {
      return { repairing: document.status === "indexing" };
    }
    if (document.status !== "success")
      throw new Error("Source not found or not ready");

    if (document.hasTodayAuthorities) await invalidateTodayAuthority(ctx, userId, [document._id]);
    await ctx.db.patch(document._id, {
      status: "indexing",
      failureReason: undefined,
      indexJobId: undefined,
      contentHash,
      sourceRevision,
    });
    await ctx.scheduler.runAfter(
      0,
      internal.documentActions.updateDocumentAiSearchMetadata,
      {
        documentId: document._id,
        userId: document.userId,
        folderId: String(document.folderId),
        filename: document.filename,
        r2Key: document.r2Key,
        expectedJobId: undefined,
        repairAttempt: 0,
      },
    );
    return { repairing: true };
  },
});

export const updateDocumentFilename = internalMutation({
  args: {
    id: v.id("documents"),
    filename: v.string(),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.id, { filename: args.filename });
  },
});

export const countsByFolder = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getOptionalAuthUserId(ctx);
    if (!userId) return [] as Array<{ folderId: string; count: number }>;

    const docs = await ctx.db
      .query("documents")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();

    const liveFolders = createLiveFolderChecker(ctx, userId);
    const counts = new Map<string, number>();
    const visible = await outsidePilotSpace(ctx, 'documents', docs);
    for (const d of visible) {
      const folder = await liveFolders.getLiveFolder(d.folderId);
      if (!folder || hasStoredPilotScope(folder)) continue;
      const key = d.folderId as unknown as string;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }

    return Array.from(counts.entries()).map(([folderId, count]) => ({
      folderId,
      count,
    }));
  },
});

export const updateDocumentStatus = internalMutation({
  args: {
    id: v.id("documents"),
    initialUpload: v.optional(v.literal(true)),
    status: v.union(
      v.literal("processing"),
      v.literal("indexing"),
      v.literal("success"),
      v.literal("failed"),
    ),
    failureReason: v.optional(v.string()),
    indexJobId: v.optional(v.string()),
    r2Key: v.optional(v.string()),
    contentHash: v.optional(v.string()),
    sourceRevision: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const patch: Record<string, unknown> = {
      status: args.status,
      failureReason: args.status !== "failed" ? undefined : args.failureReason,
    };
    if (args.indexJobId !== undefined) patch.indexJobId = args.indexJobId;
    if (args.r2Key !== undefined) patch.r2Key = args.r2Key;
    if (args.contentHash !== undefined) patch.contentHash = args.contentHash;
    if (args.sourceRevision !== undefined)
      patch.sourceRevision = args.sourceRevision;
    if (args.status === "indexing" && !LEARN_MEASUREMENT_CAPABILITIES.responses) {
      const current = args.initialUpload ? null : await ctx.db.get(args.id);
      if (current?.hasTodayAuthorities && current.status === "success") {
        const indexedAt = Date.now();
        await appendTodayDependencyEvent(ctx, current.userId, { indexingDocumentId: current._id }, indexedAt);
        patch.indexingStartedAt = indexedAt;
      }
      await ctx.db.patch(args.id, patch);
      return;
    }
    if (args.status !== "success" || args.sourceRevision !== undefined || args.contentHash !== undefined || args.r2Key !== undefined) {
      const current = await ctx.db.get(args.id);
      if (current?.status === "success" && (current.hasTodayAuthorities || LEARN_MEASUREMENT_CAPABILITIES.responses) && (args.status !== "success"
        || args.sourceRevision !== undefined && args.sourceRevision !== current.sourceRevision
        || args.contentHash !== undefined && args.contentHash !== current.contentHash
        || args.r2Key !== undefined && args.r2Key !== current.r2Key)) {
        await invalidateTodayAuthority(ctx, current.userId, [args.id], Date.now(), undefined, args.status === "indexing" ? "indexing" : undefined);
      }
    }
    await ctx.db.patch(args.id, patch);
  },
});

export const assignDocumentIndexJob = internalMutation({
  args: {
    id: v.id("documents"),
    expectedIndexJobId: v.optional(v.string()),
    expectedFolderId: v.id("folders"),
    expectedR2Key: v.optional(v.string()),
    indexJobId: v.string(),
  },
  handler: async (ctx, args) => {
    const doc = await ctx.db.get(args.id);
    if (
      !doc ||
      doc.status !== "indexing" ||
      doc.indexJobId !== args.expectedIndexJobId ||
      doc.folderId !== args.expectedFolderId ||
      doc.r2Key !== args.expectedR2Key
    )
      return false;

    await ctx.db.patch(args.id, { indexJobId: args.indexJobId });
    return true;
  },
});

export const finalizeDocumentIndexing = internalMutation({
  args: {
    id: v.id("documents"),
    expectedIndexJobId: v.optional(v.string()),
    expectedFolderId: v.id("folders"),
    expectedR2Key: v.optional(v.string()),
    status: v.union(v.literal("success"), v.literal("failed")),
    failureReason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const doc = await ctx.db.get(args.id);
    if (
      !doc ||
      doc.status !== "indexing" ||
      doc.indexJobId !== args.expectedIndexJobId ||
      doc.folderId !== args.expectedFolderId ||
      doc.r2Key !== args.expectedR2Key
    )
      return false;

    if (LEARN_MEASUREMENT_CAPABILITIES.responses && args.status === 'success') await classifyPersonalWorkDocumentForRecord(teachingPublication(ctx).admission.ctx, { kind: 'document', id: doc._id })
    await ctx.db.patch(args.id, {
      status: args.status,
      failureReason: args.status === "failed" ? args.failureReason : undefined,
    });
    if (args.status === 'success') await publishTeaching(ctx, doc.userId, [
      { artifact: { kind: 'document', id: doc._id }, key: 'whole' },
      { artifact: { kind: 'document_chunk', id: doc._id }, key: 'chunk-set' },
    ], { kind: 'document', id: doc._id })
    return true;
  },
});

export const getDocument = internalQuery({
  args: { id: v.id("documents") },
  handler: async (ctx, args) => {
    const document = await ctx.db.get(args.id)
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && document?.status === 'indexing') await classifyPersonalWorkDocumentForRecord(teachingPublication(ctx).admission.ctx, { kind: 'document', id: document._id })
    return document;
  },
});

export const commitIngestionFailure = internalMutation({
  args: { id: v.id("documents"), failureReason: v.string(), r2Key: v.optional(v.string()), taskId: v.optional(v.id("tasks")) },
  handler: async (ctx, args) => {
    const document = await ctx.db.get(args.id);
    if (!document || document.status === "failed") return { status: "already_unavailable" as const };
    if (document.status === "success") return { status: "already_indexed" as const };
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && document.status === "indexing") {
      await classifyPersonalWorkDocumentForRecord(teachingPublication(ctx).admission.ctx, { kind: "document", id: document._id });
    }
    const taskId = args.taskId ?? document.taskId;
    if (taskId) await ctx.runMutation(internal.tasks.fail, { taskId, error: args.failureReason });
    const r2Key = args.r2Key ?? document.r2Key;
    await ctx.db.patch(args.id, { status: "failed", failureReason: args.failureReason, r2Key });
    return { status: "failed" as const, userId: document.userId, r2Key };
  },
});

export const enqueueFailedDocumentCleanup = internalMutation({
  args: {
    userId: v.string(),
    documentId: v.string(),
    retryAiSearch: v.boolean(),
    retryR2: v.boolean(),
    r2Key: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    let r2Enqueued = false;
    let aiSearchEnqueued = false;

    if (args.retryR2 && args.r2Key) {
      await ctx.db.insert("pendingCleanup", {
        userId: args.userId,
        documentId: args.documentId,
        r2Key: args.r2Key,
        kind: "r2",
        attempts: 0,
      });
      r2Enqueued = true;
    }

    if (args.retryAiSearch) {
      await ctx.db.insert("pendingCleanup", {
        userId: args.userId,
        documentId: args.documentId,
        r2Key: args.r2Key,
        kind: "ai-search",
        attempts: 0,
      });
      aiSearchEnqueued = true;
    }

    return { r2Enqueued, aiSearchEnqueued };
  },
});

export const removeFailedDocument = internalMutation({
  args: { id: v.id("documents") },
  handler: async (ctx, args) => {
    const doc = await ctx.db.get(args.id);
    if (!doc || doc.status !== "failed") return;

    const folder = await ctx.db.get(doc.folderId);
    if (folder) {
      await ctx.db.patch(doc.folderId, {
        documentCount: Math.max(0, folder.documentCount - 1),
        updatedAt: Date.now(),
      });
    }

    const reportRevokedAt = await revokeMeasurementReports(ctx, doc.userId, [doc._id], {
      kind: "document",
      documentId: doc._id,
    });
    await ctx.scheduler.runAfter(
      0,
      internal.learnV2Retention.purgeFolderDocumentSources,
      { userId: doc.userId, documentId: doc._id, reportRevokedAt },
    );
    await ctx.scheduler.runAfter(
      0,
      internal.learnV2Retention.purgeFolderDocumentManifestHeaders,
      { userId: doc.userId, documentId: doc._id },
    );
    await ctx.db.delete(args.id);
  },
});

export const deleteDocument = mutation({
  args: { id: v.id("documents") },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    const doc = await ctx.db.get(args.id);
    if (!doc || doc.userId !== userId) {
      throw new Error("Document not found");
    }

    const folder = await ctx.db.get(doc.folderId);
    const { r2Enqueued, aiSearchEnqueued } = await enqueueDocumentCleanup(ctx, {
      userId,
      documentId: String(doc._id),
      status: doc.status,
      r2Key: doc.r2Key,
    });

    if (folder) {
      await ctx.db.patch(doc.folderId, {
        documentCount: Math.max(0, folder.documentCount - 1),
        updatedAt: Date.now(),
      });
    }

    if (doc.fileId) {
      try {
        await ctx.storage.delete(doc.fileId);
      } catch {
        // best-effort; blob may already be gone
      }
    }
    const reportRevokedAt = await revokeMeasurementReports(ctx, userId, [doc._id], {
      kind: "document",
      documentId: doc._id,
    });
    await ctx.scheduler.runAfter(
      0,
      internal.learnV2Retention.purgeFolderDocumentSources,
      { userId, documentId: doc._id, reportRevokedAt },
    );
    await ctx.scheduler.runAfter(
      0,
      internal.learnV2Retention.purgeFolderDocumentManifestHeaders,
      { userId, documentId: doc._id },
    );
    await ctx.db.delete(args.id);

    if (r2Enqueued || aiSearchEnqueued) {
      await ctx.scheduler.runAfter(
        0,
        internal.accountDeletion.drainPendingCleanup,
        { userId },
      );
    }
  },
});

export const moveDocument = mutation({
  args: {
    id: v.id("documents"),
    destinationFolderId: v.id("folders"),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    const doc = await ctx.db.get(args.id);
    if (!doc || doc.userId !== userId) {
      throw new Error("Document not found");
    }

    if (doc.folderId === args.destinationFolderId) {
      throw new Error("Document is already in this folder");
    }

    const destFolder = await ctx.db.get(args.destinationFolderId);
    if (!destFolder || destFolder.userId !== userId) {
      throw new Error("Folder not found");
    }

    const srcFolder = await ctx.db.get(doc.folderId);
    if (!srcFolder || srcFolder.userId !== userId) {
      throw new Error("Document not found");
    }

    const knownFolders = new Map<string, Doc<"folders">>([
      [String(destFolder._id), destFolder],
      [String(srcFolder._id), srcFolder],
    ]);
    if (!(await isFolderAncestryLive(ctx, userId, destFolder, knownFolders))) {
      throw new Error("Folder not found");
    }
    if (!(await isFolderAncestryLive(ctx, userId, srcFolder, knownFolders))) {
      throw new Error("Document not found");
    }

    const shouldReindex = doc.status === "success" || doc.status === "indexing";
    if (doc.hasTodayAuthorities) await invalidateTodayAuthority(ctx, userId, [doc._id]);
    await ctx.db.patch(args.id, {
      folderId: args.destinationFolderId,
      ...(shouldReindex
        ? {
            status: "indexing" as const,
            failureReason: undefined,
            indexJobId: undefined,
          }
        : {}),
    });

    if (shouldReindex) {
      await ctx.scheduler.runAfter(
        0,
        internal.documentActions.updateDocumentAiSearchMetadata,
        {
          documentId: args.id,
          userId,
          folderId: String(args.destinationFolderId),
          filename: doc.filename,
          r2Key: doc.r2Key,
        },
      );
    }

    if (srcFolder) {
      await ctx.db.patch(doc.folderId, {
        documentCount: Math.max(0, srcFolder.documentCount - 1),
        updatedAt: Date.now(),
      });
    }

    await ctx.db.patch(args.destinationFolderId, {
      documentCount: destFolder.documentCount + 1,
      updatedAt: Date.now(),
    });
  },
});

export async function readTeachingScopeForOwner(ctx: QueryCtx, userId: string, args: {
  folderId?: Id<'folders'>, courseId?: Id<'courses'>, documentIds?: Id<'documents'>[],
}, loaded?: ReadonlyMap<Id<'documents'>, Doc<'documents'>>) {
  let ids = args.documentIds
  if (ids && ids.length > 64) teachingUnavailable()
  if (args.courseId) {
    const course = await ctx.db.get(args.courseId)
    if (!course || course.userId !== userId) teachingUnavailable()
    const links = await ctx.db.query('courseSourceDocs').withIndex('by_courseId', q => q.eq('courseId', course._id)).take(65)
    if (links.length > 64 || links.some(link => link.userId !== userId)) teachingUnavailable()
    ids = links.flatMap(link => link.documentId ? [link.documentId] : [])
  } else if (args.folderId) {
    const folder = await getLiveFolder(ctx, userId, args.folderId)
    if (!folder) teachingUnavailable()
    assertStoredOrdinaryScope(folder)
    if (!ids) {
      const documents = await ctx.db.query('documents').withIndex('by_folderId', q => q.eq('folderId', folder._id)).take(65)
      if (documents.length > 64) teachingUnavailable()
      ids = documents.map(document => document._id)
    }
  } else if (!ids) {
    const documents = await ctx.db.query('documents').withIndex('by_userId', q => q.eq('userId', userId)).take(65)
    if (documents.length > 64) teachingUnavailable()
    ids = documents.map(document => document._id)
  }
  const documents: Doc<'documents'>[] = []
  for (const id of new Set(ids)) {
    const document = loaded?.get(id) ?? await ctx.db.get(id)
    if (!document || document.userId !== userId || args.folderId && document.folderId !== args.folderId) teachingUnavailable()
    documents.push(document)
  }
  await assertTeachingInputs(ctx, userId, documents.map(document => ({ kind: 'document', id: document._id })), undefined, false)
  return documents.map(document => ({ documentId: document._id, folderId: document.folderId, filename: document.filename, contentHash: document.contentHash, sourceRevision: document.sourceRevision, r2Key: document.r2Key }))
}

export const getTeachingScope = query({
  args: { folderId: v.optional(v.id('folders')), courseId: v.optional(v.id('courses')), documentIds: v.optional(v.array(v.id('documents'))) },
  returns: v.array(teachingSource),
  handler: async (ctx, args) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return []
    const userId = await requireAuth(ctx)
    return await readTeachingScopeForOwner(ctx, userId, args)
  },
})
