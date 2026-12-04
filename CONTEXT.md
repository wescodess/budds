# Budds

Budds turns a learner's selected source material into grounded study experiences. This glossary names the product concepts shared by the Audio Overview experience, generation pipeline, persistence model, and implementation issues.

## Audio Overview language

**Audio Overview**:
A source-grounded, generated conversation between two stable Hosts that a learner can listen to, share, download, and discuss.
_Avoid_: Podcast as an internal model name, audio summary

**Host**:
One of the two persistent speaker identities in an Audio Overview.
_Avoid_: TTS voice, agent, narrator

**Audio Profile**:
A versioned definition of the two Hosts' voices and shared performance direction for an Audio Overview.
_Avoid_: Voice profile, voice pair, provider settings

**Source Manifest**:
The immutable set of owned source revisions authorized for one Generation Job.
_Avoid_: Folder context, retrieved chunks, source list

**Outline**:
The planned learning and narrative progression of an Audio Overview before dialogue is written.
_Avoid_: Summary, script plan

**Claim Ledger**:
The set of factual claims approved for a Dialogue Script, each linked to supporting entries in the Source Manifest.
_Avoid_: Citations, source indexes

**Dialogue Script**:
The complete source-grounded sequence of Scenes and Utterances approved for rendering.
_Avoid_: Transcript when referring to pre-render text, prompt output

**Scene**:
A coherent, jointly rendered portion of a Dialogue Script containing both Hosts and a bounded section of the narrative arc.
_Avoid_: Chunk, turn batch, audio part

**Utterance**:
One Host's bounded spoken contribution within a Scene, including its claim references and delivery intent.
_Avoid_: Turn, message, line

**Audio Renderer**:
The provider adapter that converts a Scene into two-host audio under an Audio Profile.
_Avoid_: TTS engine, voice API

**Audio Artifact**:
An immutable playable media object produced for an Audio Overview, Scene, or Interjection.
_Avoid_: Blob, audio file, storage ID

**Generation Job**:
The authoritative durable attempt that reserves usage, freezes a Source Manifest, and produces or fails to produce one Audio Overview revision.
_Avoid_: Task when referring to audio generation, request

**Quality Gate**:
A recorded decision that accepts or rejects a Dialogue Script, Scene, or Audio Artifact against grounding, duration, speaker, and media criteria.
_Avoid_: Validation when referring to the product decision

**Alignment**:
Versioned timing evidence that maps the known Utterances and words of a Dialogue Script onto its rendered Audio Artifact.
_Avoid_: Transcription, estimated timing

**Interjection**:
A private listener-session question and grounded audio response that temporarily pauses, then resumes, the immutable Audio Overview.
_Avoid_: Spliced turn, edited podcast, interruption record

## Learn language

**Void**:
The single learner-facing place where someone pursues a goal, from one question through to mastery. Internally it currently spans `learningVoids` and, on `dev`, `learningThreads`.
_Avoid_: Thread, Mission, Course, Session Void, Learning Compiler in learner-facing copy

**Learner Model**:
The cross-topic, learner-editable record of Knowledge, Support, and Preferences used to choose and shape what happens next.
_Avoid_: Learning style, learner type, persona

**Learner Brief**:
The bounded, deterministic summary of the Learner Model and current purpose given to a generator for one step.
_Avoid_: Prompt context, memory dump

**Provenance Tier**:
The visible origin of teaching content: T0 accepted and verified, T1 fetched web, T2 model knowledge.
_Avoid_: Confidence level, trust score

**Measurement Item**:
An assessment item held out of all teaching and practice, used only to test unassisted capability.
_Avoid_: Quiz question, practice item

**Teaching Epoch (`epochId` + `digest`)**:
An immutable snapshot of teaching behavior and compatibility policies, identified by its opaque `epochId` together with its canonical `digest`. Treatment work carries an internal reference to its teaching epoch (withheld from learner exports so presence or value cannot reveal the arm); unstamped work follows the frozen baseline on `dev`.

**Measurement Epoch (`epoch`)**:
One field of the Phase C measurement protocol and one dimension of the measurement report stratum. It sits alongside separate protocol version, cohort version, baseline SHA, flow, surface, case allocation, scorer, and clock pins, which govern measurement independently of the teaching epoch.

**Verified Learning Gain**:
The change in unassisted score from a cold attempt to a delayed check on a new, equivalent item.
_Avoid_: Progress, completion, mastery percentage

## Adaptive Learn language

**Learning Thread**:
The internal learner-owned record behind a Void on the adaptive plane, holding a learning need and its continuing activities, artifacts, and next move. The `learningThreads` and `learningVoids` records are not merged yet.
_Avoid_: Learning Thread in learner-facing copy (use Void), study session

**Leave**:
A reversible pause of a Learning Thread that preserves the point from which the learner can resume.
_Avoid_: End, abandon

**End**:
An explicit terminal choice that keeps a Learning Thread available for review without resuming its activities.
_Avoid_: Leave, delete

**Unresolved Point**:
The learner's stated gap or an explicitly chosen next move that remains open in a Learning Thread. It does not imply a score or mastery state.
_Avoid_: Desired outcome, inferred misconception

**Resume Target**:
A Learning Thread offered to a returning learner for unfinished work, knowledge marked for review, or source recovery. Recency only distinguishes threads with the same kind of need.
_Avoid_: Latest thread

**Worth Revisiting**:
A Home prompt for a capability with a persisted needs-review state. A recent thread or changed source alone does not qualify.
_Avoid_: Recent activity, source recovery

**Promotion Proposal**:
A learner-requested, pinned invitation to continue meaningful work in review or mastery. It is not a mastery attempt, mastery claim, or scheduled session.
_Avoid_: Automatic mastery, mastery result

**Cross-feature Contribution**:
A learner-authorized reference that brings prior Chat, Quiz, Flashcards, Audio Overview, or document context into a Learning Thread while retaining its origin and factual classification. It does not by itself establish mastery.
_Avoid_: Imported memory, mastery result

**Shared Activity Lineage**:
A producer-verified, owner-scoped link showing that distinct Cross-feature Contributions refer to one authoritative activity or attempt. Shared source material or session content alone does not prove that two attempts are the same.
_Avoid_: Client-claimed alias, matching content
