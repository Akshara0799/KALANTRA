//! Kalantra Studio commands: project versioning/snapshots, review & collaboration, Fusion-style
//! VFX node graphs (synced live to real clip effects/masks), screenplay & storyboard breakdown,
//! generative media & TTS synthesis, and automated technical QC scanning. (Tantra, the AI
//! assistant, is the TypeScript workspace in packages/tantra-*; it edits through the regular commands.)

use kalantra_media::Generator;
use kalantra_media::generators::GeneratorSource;
use kalantra_project::kalantra::{
    CollaboratorRole, ColorLookPreset, CompanionRoundTrip, EffectMacro, ExportQueueItem, GenMediaJob, GenModality, ProjectRevision, PromptTemplate, QcIssue,
    QcReport, ReviewAnnotation, ReviewApproval, ReviewComment, ReviewReply, Scene3DObject, Scene3DObjectKind, ScreenplayBlock, StoryboardPanel, StyleProfile, TrackerPoint, VfxEdge, VfxNode, VfxNodeGraph, VfxNodeKind,
};
use kalantra_project::{
    ClipId, EffectInstance, ItemId, ItemKind, Label, Marker, MarkerId, MarkerKind, Mask, ParamValue, Project, TrackKind, find_effect,
};
use kalantra_time::{FrameRate, TICKS_PER_SECOND, Tick, TimeRange};
use serde_json::{Value, json};

use crate::commands::{CommandSpec, always, bad, bool_p, has_seq, str_p, u64_p};
use crate::{EngineError, Result, Session};

fn unix_now() -> u64 {
    #[cfg(not(target_arch = "wasm32"))]
    {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
    }
    #[cfg(target_arch = "wasm32")]
    {
        0
    }
}

fn target_clip(s: &Session, p: &Value) -> Result<ClipId> {
    if let Some(c) = u64_p(p, "clip") {
        return Ok(ClipId(c));
    }
    s.state.selection.first().copied().ok_or_else(|| bad("kalantra.vfx", "select a timeline clip first"))
}

fn default_params_for_node(kind: VfxNodeKind) -> std::collections::BTreeMap<String, f64> {
    let mut m = std::collections::BTreeMap::new();
    match kind {
        VfxNodeKind::Transform => {
            m.insert("scale".into(), 100.0);
            m.insert("rotation".into(), 0.0);
            m.insert("opacity".into(), 100.0);
        }
        VfxNodeKind::ColorCorrect => {
            m.insert("exposure".into(), 0.0);
            m.insert("contrast".into(), 0.0);
            m.insert("saturation".into(), 100.0);
        }
        VfxNodeKind::GaussianBlur => {
            m.insert("blurriness".into(), 12.0);
        }
        VfxNodeKind::Glow => {
            m.insert("glow".into(), 40.0);
            m.insert("brightness".into(), 220.0);
        }
        VfxNodeKind::ChromaKey => {
            m.insert("tolerance".into(), 25.0);
            m.insert("spill".into(), 50.0);
        }
        VfxNodeKind::LensDistort => {
            m.insert("curvature".into(), -10.0);
        }
        VfxNodeKind::DepthBlur => {
            m.insert("blur_length".into(), 15.0);
        }
        _ => {}
    }
    m
}

/// Synchronizes a clip's `VfxNodeGraph` onto its actual `TrackItem` intrinsic & standard effects
/// so every node change renders live in the Program monitor and final export.
fn sync_graph_to_clip(p: &mut Project, seq_id: ItemId, clip_id: ClipId) {
    let Some(graph) = p.studio.node_graphs.get(&clip_id).cloned() else { return };
    let Some(seq) = p.sequence_mut(seq_id) else { return };
    let Some((_, item)) = seq.find_item_mut(clip_id) else { return };

    for node in &graph.nodes {
        match node.kind {
            VfxNodeKind::Transform => {
                if let Some(motion) = item.effects.iter_mut().find(|e| e.effect == "motion") {
                    if let Some(scale) = node.params.get("scale")
                        && let Some(param) = motion.param_mut("scale")
                    {
                        param.value = ParamValue::Float(if node.enabled { *scale } else { 100.0 });
                    }
                    if let Some(rot) = node.params.get("rotation")
                        && let Some(param) = motion.param_mut("rotation")
                    {
                        param.value = ParamValue::Float(if node.enabled { *rot } else { 0.0 });
                    }
                }
                if let Some(opacity) = item.effects.iter_mut().find(|e| e.effect == "opacity")
                    && let Some(op) = node.params.get("opacity")
                    && let Some(param) = opacity.param_mut("opacity")
                {
                    param.value = ParamValue::Float(if node.enabled { *op } else { 100.0 });
                }
            }
            VfxNodeKind::PolygonMask => {
                if let Some(opacity) = item.effects.iter_mut().find(|e| e.effect == "opacity")
                    && node.enabled
                    && opacity.masks.is_empty()
                {
                    opacity.masks.push(Mask::new("Mask 1", kalantra_project::mask::MaskPath::rect(0.15, 0.15, 0.85, 0.85)));
                }
            }
            kind => {
                if let Some(eff_id) = kind.effect_id() {
                    let pos = item.effects.iter().position(|e| e.effect == eff_id);
                    let idx = match pos {
                        Some(i) => i,
                        None if node.enabled => {
                            if let Some(def) = find_effect(eff_id) {
                                let inst = def.instance();
                                item.effects.push(inst);
                                item.effects.len() - 1
                            } else {
                                continue;
                            }
                        }
                        None => continue,
                    };
                    let eff: &mut EffectInstance = &mut item.effects[idx];
                    eff.enabled = node.enabled;
                    for (k, v) in &node.params {
                        if let Some(param) = eff.param_mut(k) {
                            param.value = ParamValue::Float(*v);
                        }
                    }
                }
            }
        }
    }
}

fn ensure_graph(p: &mut Project, clip_id: ClipId) -> &mut VfxNodeGraph {
    p.studio.node_graphs.entry(clip_id).or_insert_with(VfxNodeGraph::default_pipeline)
}

fn parse_node_kind(name: &str) -> Result<VfxNodeKind> {
    VfxNodeKind::ALL
        .iter()
        .copied()
        .find(|k| k.label().eq_ignore_ascii_case(name) || format!("{k:?}").eq_ignore_ascii_case(name))
        .ok_or_else(|| bad("kalantra.vfx", format!("unknown VFX node kind `{name}`")))
}

fn snapshot_create(s: &mut Session, p: &Value) -> Result<Value> {
    let label = str_p(p, "label").unwrap_or("Checkpoint").to_string();
    let branch = str_p(p, "branch").map(str::to_string).unwrap_or_else(|| {
        if s.project.studio.active_branch.is_empty() { "main".into() } else { s.project.studio.active_branch.clone() }
    });
    let notes = str_p(p, "notes").unwrap_or("").to_string();
    let mut clean = (*s.project).clone();
    clean.studio.revisions.clear();
    let snapshot_json = serde_json::to_string(&clean).map_err(|e| EngineError::Other(e.to_string()))?;
    let seq_count = s.project.sequences().count();
    let clip_count = s
        .project
        .sequences()
        .filter_map(|it| match &it.kind {
            ItemKind::Sequence(q) => Some(q.all_tracks().map(|t| t.items.len()).sum::<usize>()),
            _ => None,
        })
        .sum();
    let id = s.edit("Save Snapshot", |proj, _| {
        let id = proj.studio.alloc_studio_id();
        proj.studio.active_branch = branch.clone();
        proj.studio.revisions.push(ProjectRevision {
            id,
            label: label.clone(),
            branch: branch.clone(),
            created_unix: unix_now(),
            notes,
            sequence_count: seq_count,
            clip_count,
            snapshot_json,
        });
        Ok(id)
    })?;
    Ok(json!({"id": id, "label": label, "branch": branch}))
}

fn snapshot_restore(s: &mut Session, p: &Value) -> Result<Value> {
    let rev_id = u64_p(p, "id").ok_or_else(|| bad("kalantra.snapshot.restore", "`id` is required"))?;
    let rev = s
        .project
        .studio
        .revisions
        .iter()
        .find(|r| r.id == rev_id)
        .cloned()
        .ok_or_else(|| bad("kalantra.snapshot.restore", format!("revision {rev_id} not found")))?;
    let mut restored: Project = serde_json::from_str(&rev.snapshot_json).map_err(|e| EngineError::Other(e.to_string()))?;
    restored.studio.revisions = s.project.studio.revisions.clone();
    restored.studio.active_branch = rev.branch.clone();
    s.edit("Restore Snapshot", |proj, st| {
        *proj = restored;
        st.selection.clear();
        if let Some(first_seq) = proj.sequences().next() {
            st.active_sequence = Some(first_seq.id);
        }
        Ok(())
    })?;
    Ok(json!({"restored": rev_id, "label": rev.label}))
}

fn project_configure(s: &mut Session, p: &Value) -> Result<Value> {
    let name = str_p(p, "name").map(str::to_string);
    let width = p.get("width").and_then(Value::as_u64).and_then(|v| u32::try_from(v).ok());
    let height = p.get("height").and_then(Value::as_u64).and_then(|v| u32::try_from(v).ok());
    let fps = p.get("fps").and_then(Value::as_f64);
    let sample_rate = p.get("sampleRate").and_then(Value::as_u64).and_then(|v| u32::try_from(v).ok());
    let template = str_p(p, "template").map(str::to_string);
    s.edit("Configure Project", |proj, st| {
        if let Some(n) = name
            && !n.trim().is_empty()
        {
            proj.name = n;
        }
        if let Some(t) = template {
            proj.studio.template_name = Some(t);
        }
        if let Some(seq_id) = st.active_sequence
            && let Some(seq) = proj.sequence_mut(seq_id)
        {
            if let Some(w) = width {
                seq.settings.width = w.clamp(128, 7680);
            }
            if let Some(h) = height {
                seq.settings.height = h.clamp(128, 4320);
            }
            if let Some(f) = fps {
                seq.settings.frame_rate = rate_from_f64(f);
            }
            if let Some(sr) = sample_rate {
                seq.settings.sample_rate = sr;
            }
        }
        Ok(())
    })?;
    Ok(json!({"configured": true}))
}

fn rate_from_f64(fps: f64) -> FrameRate {
    if (fps - 23.976).abs() < 0.02 {
        FrameRate::FPS_23_976
    } else if (fps - 24.0).abs() < 0.02 {
        FrameRate::FPS_24
    } else if (fps - 25.0).abs() < 0.02 {
        FrameRate::FPS_25
    } else if (fps - 29.97).abs() < 0.02 {
        FrameRate::FPS_29_97
    } else if (fps - 30.0).abs() < 0.02 {
        FrameRate::FPS_30
    } else if (fps - 50.0).abs() < 0.02 {
        FrameRate::FPS_50
    } else if (fps - 59.94).abs() < 0.02 {
        FrameRate::FPS_59_94
    } else {
        FrameRate::FPS_60
    }
}

fn media_tag(s: &mut Session, p: &Value) -> Result<Value> {
    let item = u64_p(p, "item").ok_or_else(|| bad("kalantra.media.tag", "`item` is required"))?;
    let tag = str_p(p, "tag").ok_or_else(|| bad("kalantra.media.tag", "`tag` is required"))?.trim().to_string();
    let remove = bool_p(p, "remove").unwrap_or(false);
    if tag.is_empty() {
        return Err(bad("kalantra.media.tag", "`tag` must not be empty"));
    }
    s.edit("Tag Media", |proj, _| {
        let tags = proj.studio.media_tags.entry(item).or_default();
        if remove {
            tags.retain(|t| !t.eq_ignore_ascii_case(&tag));
        } else if !tags.iter().any(|t| t.eq_ignore_ascii_case(&tag)) {
            tags.push(tag.clone());
        }
        Ok(())
    })?;
    Ok(json!({"item": item, "tag": tag}))
}

fn review_comment(s: &mut Session, p: &Value) -> Result<Value> {
    let text = str_p(p, "text").ok_or_else(|| bad("kalantra.review.comment", "`text` is required"))?.trim().to_string();
    if text.is_empty() {
        return Err(bad("kalantra.review.comment", "`text` must not be empty"));
    }
    let author = str_p(p, "author").unwrap_or("Editor").to_string();
    let category = str_p(p, "category").unwrap_or("Note").to_string();
    let pinned = bool_p(p, "pinned").unwrap_or(true);
    let time_ticks = p.get("time").and_then(Value::as_i64).unwrap_or(s.playhead().0);
    let end_ticks = p.get("end").and_then(Value::as_i64);
    let annotation = str_p(p, "shape").map(|shape| ReviewAnnotation {
        shape: shape.to_string(),
        x: p.get("x").and_then(Value::as_f64).unwrap_or(0.35) as f32,
        y: p.get("y").and_then(Value::as_f64).unwrap_or(0.35) as f32,
        w: p.get("w").and_then(Value::as_f64).unwrap_or(0.3) as f32,
        h: p.get("h").and_then(Value::as_f64).unwrap_or(0.25) as f32,
        color_hex: "#d4af37".into(),
    });
    let id = s.edit("Add Review Comment", |proj, _| {
        let id = proj.studio.alloc_studio_id();
        proj.studio.review_comments.push(ReviewComment {
            id,
            author,
            time_ticks,
            end_ticks,
            text,
            category,
            pinned,
            resolved: false,
            created_unix: unix_now(),
            annotation,
            replies: Vec::new(),
            task_created: false,
        });
        Ok(id)
    })?;
    Ok(json!({"id": id}))
}

fn review_reply(s: &mut Session, p: &Value) -> Result<Value> {
    let cid = u64_p(p, "id").ok_or_else(|| bad("kalantra.review.reply", "`id` is required"))?;
    let text = str_p(p, "text").ok_or_else(|| bad("kalantra.review.reply", "`text` is required"))?.trim().to_string();
    let author = str_p(p, "author").unwrap_or("Reviewer").to_string();
    s.edit("Reply to Comment", |proj, _| {
        let rid = proj.studio.alloc_studio_id();
        let comment = proj
            .studio
            .review_comments
            .iter_mut()
            .find(|c| c.id == cid)
            .ok_or_else(|| bad("kalantra.review.reply", format!("comment {cid} not found")))?;
        comment.replies.push(ReviewReply { id: rid, author, text, created_unix: unix_now() });
        Ok(())
    })?;
    Ok(json!({"id": cid}))
}

fn review_resolve(s: &mut Session, p: &Value) -> Result<Value> {
    let cid = u64_p(p, "id").ok_or_else(|| bad("kalantra.review.resolve", "`id` is required"))?;
    let resolved = s.edit("Toggle Resolve Comment", |proj, _| {
        let comment = proj
            .studio
            .review_comments
            .iter_mut()
            .find(|c| c.id == cid)
            .ok_or_else(|| bad("kalantra.review.resolve", format!("comment {cid} not found")))?;
        comment.resolved = bool_p(p, "resolved").unwrap_or(!comment.resolved);
        Ok(comment.resolved)
    })?;
    Ok(json!({"id": cid, "resolved": resolved}))
}

fn review_to_task(s: &mut Session, p: &Value) -> Result<Value> {
    let cid = u64_p(p, "id").ok_or_else(|| bad("kalantra.review.toTask", "`id` is required"))?;
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    s.edit("Convert Review Comment to Marker Task", |proj, _| {
        let (ticks, text, author) = {
            let c = proj
                .studio
                .review_comments
                .iter_mut()
                .find(|c| c.id == cid)
                .ok_or_else(|| bad("kalantra.review.toTask", format!("comment {cid} not found")))?;
            c.task_created = true;
            (c.time_ticks, c.text.clone(), c.author.clone())
        };
        let mid = MarkerId(proj.alloc_id());
        if let Some(seq) = proj.sequence_mut(seq_id) {
            seq.markers.push(Marker {
                id: mid,
                start: Tick(ticks.max(0)),
                duration: Tick::ZERO,
                name: format!("Task: {author}"),
                comment: text,
                color: Label::Mango,
                custom_color: None,
                kind: MarkerKind::Comment,
                url: String::new(),
                author,
            });
        }
        Ok(())
    })?;
    Ok(json!({"taskCreated": true, "id": cid}))
}

fn review_approve(s: &mut Session, p: &Value) -> Result<Value> {
    let stage = str_p(p, "stage").unwrap_or("Rough Cut").to_string();
    let status = str_p(p, "status").unwrap_or("Approved").to_string();
    let reviewer = str_p(p, "reviewer").unwrap_or("Lead Producer").to_string();
    let notes = str_p(p, "notes").unwrap_or("").to_string();
    s.edit("Update Review Approval", |proj, _| {
        if let Some(existing) = proj.studio.review_approvals.iter_mut().find(|a| a.stage.eq_ignore_ascii_case(&stage)) {
            existing.status = status.clone();
            existing.reviewer = reviewer;
            existing.notes = notes;
            existing.updated_unix = unix_now();
        } else {
            let id = proj.studio.alloc_studio_id();
            proj.studio.review_approvals.push(ReviewApproval {
                id,
                stage: stage.clone(),
                status: status.clone(),
                reviewer,
                notes,
                updated_unix: unix_now(),
            });
        }
        Ok(())
    })?;
    Ok(json!({"stage": stage, "status": status}))
}

fn vfx_init(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    s.edit("Initialize VFX Node Graph", |proj, _| {
        ensure_graph(proj, clip);
        sync_graph_to_clip(proj, seq_id, clip);
        Ok(())
    })?;
    Ok(json!({"clip": clip.0}))
}

fn vfx_add_node(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    let kind_name = str_p(p, "kind").ok_or_else(|| bad("kalantra.vfx.addNode", "`kind` is required"))?;
    let kind = parse_node_kind(kind_name)?;
    let node_id = s.edit(format!("Add VFX Node: {}", kind.label()).as_str(), |proj, _| {
        let graph = ensure_graph(proj, clip);
        let id = graph.next_node_id.max(1);
        graph.next_node_id = id + 1;
        let offset = (graph.nodes.len() as f32) * 32.0;
        let node = VfxNode {
            id,
            kind,
            label: format!("{}{id}", kind.label()),
            pos: [180.0 + (offset % 260.0), 42.0 + ((offset * 0.35) % 88.0)],
            enabled: true,
            params: default_params_for_node(kind),
        };
        // Splice before MediaOut if possible
        let out_id = graph.nodes.iter().find(|n| n.kind == VfxNodeKind::MediaOut).map(|n| n.id);
        let prev_id = out_id
            .and_then(|oid| graph.edges.iter().find(|e| e.to_node == oid).map(|e| e.from_node))
            .or_else(|| graph.nodes.first().map(|n| n.id));
        graph.nodes.push(node);
        if let (Some(pid), Some(oid)) = (prev_id, out_id) {
            graph.edges.retain(|e| !(e.from_node == pid && e.to_node == oid));
            graph.edges.push(VfxEdge { from_node: pid, to_node: id });
            graph.edges.push(VfxEdge { from_node: id, to_node: oid });
        }
        sync_graph_to_clip(proj, seq_id, clip);
        Ok(id)
    })?;
    Ok(json!({"clip": clip.0, "node": node_id}))
}

fn vfx_toggle_node(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    let node_id = u64_p(p, "node").ok_or_else(|| bad("kalantra.vfx.toggleNode", "`node` is required"))?;
    let enabled = s.edit("Toggle VFX Node", |proj, _| {
        let graph = ensure_graph(proj, clip);
        let node = graph.nodes.iter_mut().find(|n| n.id == node_id).ok_or_else(|| bad("kalantra.vfx.toggleNode", "node not found"))?;
        node.enabled = bool_p(p, "enabled").unwrap_or(!node.enabled);
        let en = node.enabled;
        sync_graph_to_clip(proj, seq_id, clip);
        Ok(en)
    })?;
    Ok(json!({"node": node_id, "enabled": enabled}))
}

fn vfx_set_param(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    let node_id = u64_p(p, "node").ok_or_else(|| bad("kalantra.vfx.setParam", "`node` is required"))?;
    let param = str_p(p, "param").ok_or_else(|| bad("kalantra.vfx.setParam", "`param` is required"))?.to_string();
    let val = p.get("value").and_then(Value::as_f64).ok_or_else(|| bad("kalantra.vfx.setParam", "`value` must be a number"))?;
    s.edit("Adjust VFX Node Parameter", |proj, _| {
        let graph = ensure_graph(proj, clip);
        let node = graph.nodes.iter_mut().find(|n| n.id == node_id).ok_or_else(|| bad("kalantra.vfx.setParam", "node not found"))?;
        node.params.insert(param.clone(), val);
        sync_graph_to_clip(proj, seq_id, clip);
        Ok(())
    })?;
    Ok(json!({"node": node_id, "param": param, "value": val}))
}

fn has_cycle(nodes: &[VfxNode], edges: &[VfxEdge], from: u64, to: u64) -> bool {
    let mut stack = vec![to];
    let mut visited = std::collections::BTreeSet::new();
    while let Some(cur) = stack.pop() {
        if cur == from {
            return true;
        }
        if !visited.insert(cur) {
            continue;
        }
        for e in edges {
            if e.from_node == cur && nodes.iter().any(|n| n.id == e.to_node) {
                stack.push(e.to_node);
            }
        }
    }
    false
}

fn vfx_connect(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    let from = u64_p(p, "from").ok_or_else(|| bad("kalantra.vfx.connect", "`from` is required"))?;
    let to = u64_p(p, "to").ok_or_else(|| bad("kalantra.vfx.connect", "`to` is required"))?;
    if from == to {
        return Err(bad("kalantra.vfx.connect", "cannot connect a node to itself"));
    }
    s.edit("Connect VFX Nodes", |proj, _| {
        let graph = ensure_graph(proj, clip);
        if has_cycle(&graph.nodes, &graph.edges, from, to) {
            return Err(bad("kalantra.vfx.connect", "connection would introduce a cycle in the node graph"));
        }
        if !graph.edges.iter().any(|e| e.from_node == from && e.to_node == to) {
            graph.edges.push(VfxEdge { from_node: from, to_node: to });
        }
        sync_graph_to_clip(proj, seq_id, clip);
        Ok(())
    })?;
    Ok(json!({"from": from, "to": to}))
}

fn vfx_disconnect(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    let from = u64_p(p, "from").ok_or_else(|| bad("kalantra.vfx.disconnect", "`from` is required"))?;
    let to = u64_p(p, "to").ok_or_else(|| bad("kalantra.vfx.disconnect", "`to` is required"))?;
    s.edit("Disconnect VFX Nodes", |proj, _| {
        let graph = ensure_graph(proj, clip);
        graph.edges.retain(|e| !(e.from_node == from && e.to_node == to));
        sync_graph_to_clip(proj, seq_id, clip);
        Ok(())
    })?;
    Ok(json!({"disconnected": [from, to]}))
}

fn vfx_remove_node(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    let node_id = u64_p(p, "node").ok_or_else(|| bad("kalantra.vfx.removeNode", "`node` is required"))?;
    s.edit("Remove VFX Node", |proj, _| {
        let graph = ensure_graph(proj, clip);
        if let Some(node) = graph.nodes.iter().find(|n| n.id == node_id)
            && matches!(node.kind, VfxNodeKind::MediaIn | VfxNodeKind::MediaOut)
        {
            return Err(bad("kalantra.vfx.removeNode", "MediaIn and MediaOut cannot be deleted"));
        }
        let incoming: Vec<u64> = graph.edges.iter().filter(|e| e.to_node == node_id).map(|e| e.from_node).collect();
        let outgoing: Vec<u64> = graph.edges.iter().filter(|e| e.from_node == node_id).map(|e| e.to_node).collect();
        graph.nodes.retain(|n| n.id != node_id);
        graph.edges.retain(|e| e.from_node != node_id && e.to_node != node_id);
        for &f in &incoming {
            for &t in &outgoing {
                if f != t && !graph.edges.iter().any(|e| e.from_node == f && e.to_node == t) {
                    graph.edges.push(VfxEdge { from_node: f, to_node: t });
                }
            }
        }
        sync_graph_to_clip(proj, seq_id, clip);
        Ok(())
    })?;
    Ok(json!({"removed": node_id}))
}

fn vfx_set_aov(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let aov = str_p(p, "aov").unwrap_or("RGBA").to_string();
    s.edit("Select EXR AOV Layer", |proj, _| {
        let graph = ensure_graph(proj, clip);
        graph.active_exr_aov = aov.clone();
        Ok(())
    })?;
    Ok(json!({"aov": aov}))
}

fn vfx_track_point(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let name = str_p(p, "name").unwrap_or("Tracker 1").to_string();
    let x = p.get("x").and_then(Value::as_f64).unwrap_or(0.5) as f32;
    let y = p.get("y").and_then(Value::as_f64).unwrap_or(0.5) as f32;
    let id = s.edit("Add VFX Tracker Point", |proj, _| {
        let graph = ensure_graph(proj, clip);
        let id = graph.next_node_id.max(1);
        graph.next_node_id = id + 1;
        graph.tracker_points.push(TrackerPoint { id, name, x, y, confidence: 0.96, stabilized: true });
        Ok(id)
    })?;
    Ok(json!({"id": id}))
}

fn json_vec3(v: Option<&Value>) -> Option<[f32; 3]> {
    let arr = v?.as_array()?;
    if arr.len() != 3 {
        return None;
    }
    Some([arr[0].as_f64()? as f32, arr[1].as_f64()? as f32, arr[2].as_f64()? as f32])
}

fn vfx_route_viewer(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let slot = u64_p(p, "slot").unwrap_or(2);
    let node = u64_p(p, "node");
    if slot != 1 && slot != 2 {
        return Err(bad("kalantra.vfx.routeViewer", "`slot` must be 1 or 2"));
    }
    s.edit("Route VFX Viewer", |proj, _| {
        let graph = ensure_graph(proj, clip);
        if slot == 1 {
            graph.viewer_left_node = node;
        } else {
            graph.viewer_right_node = node;
        }
        Ok(())
    })?;
    Ok(json!({"clip": clip.0, "slot": slot, "node": node}))
}

fn vfx_set_spline(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let mode = str_p(p, "mode").map(str::to_string);
    let handles = p.get("handles").and_then(Value::as_array).and_then(|arr| {
        if arr.len() != 4 {
            return None;
        }
        Some([
            arr[0].as_f64()? as f32,
            arr[1].as_f64()? as f32,
            arr[2].as_f64()? as f32,
            arr[3].as_f64()? as f32,
        ])
    });
    let (final_mode, final_handles) = s.edit("Update VFX Spline Curve", |proj, _| {
        let graph = ensure_graph(proj, clip);
        if let Some(m) = mode {
            graph.spline_mode = m;
        }
        if let Some(h) = handles {
            graph.spline_handles = [h[0].clamp(0.0, 1.0), h[1].clamp(-0.5, 1.5), h[2].clamp(0.0, 1.0), h[3].clamp(-0.5, 1.5)];
        }
        Ok((graph.spline_mode.clone(), graph.spline_handles))
    })?;
    Ok(json!({"clip": clip.0, "mode": final_mode, "handles": final_handles}))
}

fn vfx_add_3d_object(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let kind_name = str_p(p, "kind").unwrap_or("Cube");
    let kind = Scene3DObjectKind::parse(kind_name).ok_or_else(|| bad("kalantra.vfx.add3dObject", format!("unknown 3D object kind `{kind_name}`")))?;
    let custom_name = str_p(p, "name").map(str::to_string);
    let (id, name) = s.edit(format!("Add 3D {}", kind.label()).as_str(), |proj, _| {
        let graph = ensure_graph(proj, clip);
        let id = graph.scene_3d.next_id.max(1);
        graph.scene_3d.next_id = id + 1;
        let offset = ((graph.scene_3d.objects.len() % 5) as f32 - 2.0) * 0.9;
        let name = custom_name.unwrap_or_else(|| format!("{}{id}", kind.label().replace(' ', "")));
        let (pos, color, intensity) = match kind {
            Scene3DObjectKind::Camera => ([offset, 1.8, 5.0], [0.95, 0.80, 0.35], 35.0),
            Scene3DObjectKind::DirectionalLight => ([2.5, 4.5, 2.0], [1.0, 0.95, 0.82], 2.0),
            Scene3DObjectKind::PointLight => ([offset, 2.5, 1.2], [0.42, 0.72, 1.0], 1.4),
            Scene3DObjectKind::SpotLight => ([offset, 3.6, 2.6], [1.0, 0.86, 0.65], 2.2),
            Scene3DObjectKind::ImagePlane => ([offset, 1.2, -1.5], [0.28, 0.44, 0.70], 1.0),
            Scene3DObjectKind::ParticleEmitter => ([offset, 0.4, 0.0], [0.96, 0.78, 0.30], 48.0),
            Scene3DObjectKind::FogVolume => ([0.0, 1.0, 0.0], [0.48, 0.56, 0.74], 0.35),
            _ => ([offset, 0.6, 0.0], [0.85, 0.68, 0.30], 1.0),
        };
        let scale = if kind == Scene3DObjectKind::ImagePlane { [3.2, 1.8, 1.0] } else { [1.0, 1.0, 1.0] };
        graph.scene_3d.objects.push(Scene3DObject {
            id,
            kind,
            name: name.clone(),
            pos,
            rot: [0.0, 0.0, 0.0],
            scale,
            color,
            intensity,
            visible: true,
        });
        Ok((id, name))
    })?;
    Ok(json!({"clip": clip.0, "id": id, "name": name, "kind": kind.label()}))
}

fn vfx_update_3d_object(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let obj_id = u64_p(p, "id").ok_or_else(|| bad("kalantra.vfx.update3dObject", "`id` is required"))?;
    s.edit("Update 3D Object", |proj, _| {
        let graph = ensure_graph(proj, clip);
        let obj = graph.scene_3d.objects.iter_mut().find(|o| o.id == obj_id).ok_or_else(|| bad("kalantra.vfx.update3dObject", "3D object not found"))?;
        if let Some(n) = str_p(p, "name") {
            obj.name = n.to_string();
        }
        if let Some(v) = json_vec3(p.get("pos")) {
            obj.pos = v;
        }
        if let Some(v) = json_vec3(p.get("rot")) {
            obj.rot = v;
        }
        if let Some(v) = json_vec3(p.get("scale")) {
            obj.scale = [v[0].max(0.05), v[1].max(0.05), v[2].max(0.05)];
        }
        if let Some(v) = json_vec3(p.get("color")) {
            obj.color = [v[0].clamp(0.0, 1.0), v[1].clamp(0.0, 1.0), v[2].clamp(0.0, 1.0)];
        }
        if let Some(int) = p.get("intensity").and_then(Value::as_f64) {
            obj.intensity = int as f32;
        }
        if let Some(vis) = bool_p(p, "visible") {
            obj.visible = vis;
        }
        Ok(())
    })?;
    Ok(json!({"clip": clip.0, "id": obj_id}))
}

fn vfx_remove_3d_object(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let obj_id = u64_p(p, "id").ok_or_else(|| bad("kalantra.vfx.remove3dObject", "`id` is required"))?;
    s.edit("Remove 3D Object", |proj, _| {
        let graph = ensure_graph(proj, clip);
        let before = graph.scene_3d.objects.len();
        graph.scene_3d.objects.retain(|o| o.id != obj_id);
        if graph.scene_3d.objects.len() == before {
            return Err(bad("kalantra.vfx.remove3dObject", "3D object not found"));
        }
        Ok(())
    })?;
    Ok(json!({"clip": clip.0, "removed": obj_id}))
}

/// Clean-room open-format export bundle (`obj` + `json` shot manifest) for external 2D/3D round-tripping.
fn vfx_export_scene_bundle(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = target_clip(s, p)?;
    let app = str_p(p, "app").unwrap_or("scene3d").to_ascii_lowercase();
    let app = if app == "compositor" { "compositor" } else { "scene3d" };
    let shot_name = str_p(p, "shotName").map(str::to_string).unwrap_or_else(|| format!("shot_clip_{}", clip.0));
    let fmt = if app == "compositor" { "shot-manifest-json" } else { "obj+scene-json" };
    let (obj, manifest) = s.edit(format!("Prepare {app} Round-Trip Bundle").as_str(), |proj, _| {
        let id = proj.studio.alloc_studio_id();
        let graph = ensure_graph(proj, clip);
        let obj = graph.scene_3d.to_obj();
        let manifest = json!({
            "schema": "kalantra.roundtrip.v1",
            "companionApp": app,
            "licenseBoundary": "external-process-open-format-only",
            "shotName": shot_name,
            "clipId": clip.0,
            "activeAov": graph.active_exr_aov,
            "nodeGraph": {
                "nodes": graph.nodes,
                "edges": graph.edges,
                "splineMode": graph.spline_mode,
                "splineHandles": graph.spline_handles,
            },
            "scene3d": graph.scene_3d,
        });
        graph.round_trips.push(CompanionRoundTrip {
            id,
            app: app.to_string(),
            shot_name: shot_name.clone(),
            export_format: fmt.to_string(),
            status: "manifest-ready".into(),
            created_unix: unix_now(),
        });
        Ok((obj, manifest))
    })?;
    Ok(json!({
        "clip": clip.0,
        "app": app,
        "format": fmt,
        "shotName": shot_name,
        "obj": obj,
        "manifest": manifest,
    }))
}

fn script_add_block(s: &mut Session, p: &Value) -> Result<Value> {
    let kind = str_p(p, "kind").unwrap_or("Action").to_string();
    let text = str_p(p, "text").unwrap_or("").to_string();
    let scene_tag = str_p(p, "sceneTag").unwrap_or("SC-01").to_string();
    let est_seconds = p.get("seconds").and_then(Value::as_f64).unwrap_or(5.0);
    let id = s.edit("Add Script Block", |proj, _| {
        let id = proj.studio.alloc_studio_id();
        proj.studio.screenplay.blocks.push(ScreenplayBlock {
            id,
            kind,
            text,
            scene_tag,
            characters: Vec::new(),
            est_seconds,
        });
        Ok(id)
    })?;
    Ok(json!({"id": id}))
}

fn storyboard_add(s: &mut Session, p: &Value) -> Result<Value> {
    let title = str_p(p, "title").unwrap_or("New Shot").to_string();
    let scene = str_p(p, "scene").unwrap_or("1").to_string();
    let shot = str_p(p, "shot").unwrap_or("A").to_string();
    let angle = str_p(p, "angle").unwrap_or("Eye Level").to_string();
    let size = str_p(p, "size").unwrap_or("Medium Shot").to_string();
    let duration_sec = p.get("duration").and_then(Value::as_f64).unwrap_or(4.0);
    let notes = str_p(p, "notes").unwrap_or("").to_string();
    let id = s.edit("Add Storyboard Panel", |proj, _| {
        let id = proj.studio.alloc_studio_id();
        proj.studio.screenplay.storyboard.push(StoryboardPanel {
            id,
            scene_number: scene,
            shot_number: shot,
            title,
            camera_angle: angle,
            shot_size: size,
            duration_sec,
            notes,
            annotation: String::new(),
            approved: false,
            linked_item: u64_p(p, "item"),
            color_hex: "#1e4ed8".into(),
        });
        Ok(id)
    })?;
    Ok(json!({"id": id}))
}

fn storyboard_approve(s: &mut Session, p: &Value) -> Result<Value> {
    let id = u64_p(p, "id").ok_or_else(|| bad("kalantra.storyboard.approve", "`id` is required"))?;
    let approved = s.edit("Toggle Storyboard Approval", |proj, _| {
        let panel = proj
            .studio
            .screenplay
            .storyboard
            .iter_mut()
            .find(|b| b.id == id)
            .ok_or_else(|| bad("kalantra.storyboard.approve", "panel not found"))?;
        panel.approved = !panel.approved;
        Ok(panel.approved)
    })?;
    Ok(json!({"id": id, "approved": approved}))
}

fn prompt_hash(text: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in text.as_bytes() {
        h = (h ^ u64::from(*b)).wrapping_mul(0x100_0000_01b3);
    }
    h
}

fn palette_from_prompt(prompt: &str, style_notes: &str) -> [f32; 6] {
    let q = format!("{prompt} {style_notes}").to_ascii_lowercase();
    if q.contains("sunset") || q.contains("warm") || q.contains("gold") || q.contains("fire") || q.contains("desert") {
        [0.85, 0.36, 0.14, 0.96, 0.78, 0.28]
    } else if q.contains("ocean") || q.contains("water") || q.contains("ice") || q.contains("cyber") || q.contains("neon") || q.contains("blue") {
        [0.08, 0.28, 0.78, 0.18, 0.76, 0.95]
    } else if q.contains("forest") || q.contains("nature") || q.contains("jungle") || q.contains("emerald") {
        [0.10, 0.42, 0.24, 0.56, 0.85, 0.42]
    } else if q.contains("noir") || q.contains("monochrome") || q.contains("night") || q.contains("shadow") {
        [0.12, 0.15, 0.22, 0.68, 0.72, 0.82]
    } else {
        let h = prompt_hash(&q);
        let r1 = ((h & 0xff) as f32 / 255.0) * 0.6 + 0.15;
        let g1 = (((h >> 8) & 0xff) as f32 / 255.0) * 0.6 + 0.15;
        let b1 = (((h >> 16) & 0xff) as f32 / 255.0) * 0.6 + 0.25;
        let r2 = (((h >> 24) & 0xff) as f32 / 255.0) * 0.6 + 0.35;
        let g2 = (((h >> 32) & 0xff) as f32 / 255.0) * 0.6 + 0.35;
        let b2 = (((h >> 40) & 0xff) as f32 / 255.0) * 0.6 + 0.35;
        [r1, g1, b1, r2, g2, b2]
    }
}

fn translate_simple(text: &str, target_lang: &str) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let tag = target_lang.trim().to_ascii_uppercase();
    let lower = trimmed.to_ascii_lowercase();
    match tag.as_str() {
        "ES" => match lower.as_str() {
            "hello" | "hi" => "Hola".into(),
            "welcome to kalantra" => "Bienvenido a Kalantra".into(),
            _ => format!("[ES] {trimmed}"),
        },
        "FR" => match lower.as_str() {
            "hello" | "hi" => "Bonjour".into(),
            "welcome to kalantra" => "Bienvenue dans Kalantra".into(),
            _ => format!("[FR] {trimmed}"),
        },
        "DE" => match lower.as_str() {
            "hello" | "hi" => "Hallo".into(),
            "welcome to kalantra" => "Willkommen bei Kalantra".into(),
            _ => format!("[DE] {trimmed}"),
        },
        "HI" => format!("[HI] {trimmed}"),
        "JA" => format!("[JA] {trimmed}"),
        _ => format!("[{tag}] {trimmed}"),
    }
}

fn place_generated_item(proj: &mut Project, seq_id: ItemId, item_id: ItemId, name: &str, track_kind: TrackKind, at: Tick, dur: Tick) {
    let rate = proj.sequence(seq_id).map(|q| q.settings.frame_rate).unwrap_or(FrameRate::FPS_23_976);
    let src_range = TimeRange::new(Tick::ZERO, rate.snap(dur));
    if let Some(mut track_item) = proj.make_track_item(item_id, track_kind, at, src_range, rate)
        && let Some(seq) = proj.sequence_mut(seq_id)
        && let Some(track) = seq.tracks_mut(track_kind).first_mut()
    {
        let end = track_item.end();
        let overlaps = track.items.iter().any(|existing| existing.start < end && existing.end() > at);
        if !overlaps {
            track_item.name = name.to_string();
            track.items.push(track_item);
            track.items.sort_by_key(|it| it.start);
        }
    }
}

fn gen_generate(s: &mut Session, p: &Value) -> Result<Value> {
    let modality_str = str_p(p, "modality").unwrap_or("Image");
    let operation = str_p(p, "operation").unwrap_or("Generate").to_string();
    let prompt = str_p(p, "prompt").ok_or_else(|| bad("kalantra.gen.generate", "`prompt` is required"))?.trim().to_string();
    if prompt.is_empty() {
        return Err(bad("kalantra.gen.generate", "`prompt` must not be empty"));
    }
    let provider = str_p(p, "provider").unwrap_or("Kalantra Local Studio").to_string();
    let model = str_p(p, "model").unwrap_or("kalantra-studio-v2").to_string();
    let aspect = str_p(p, "aspect").unwrap_or("16:9").to_string();
    let duration_sec = p.get("duration").and_then(Value::as_f64).unwrap_or(5.0).clamp(1.0, 60.0);
    let insert = bool_p(p, "insert").unwrap_or(true);
    let target_lang = str_p(p, "lang").unwrap_or("es");
    let emotion = str_p(p, "emotion").unwrap_or("Neutral");
    let tempo_bpm = p.get("bpm").and_then(Value::as_f64).unwrap_or(112.0).clamp(50.0, 190.0) as f32;
    let parent_job = u64_p(p, "parentJob");
    let existing_item = u64_p(p, "existingItem").filter(|id| s.project.item(ItemId(*id)).is_some());

    let gov = &s.project.studio.governance;
    let is_cloud = provider.to_ascii_lowercase().contains("cloud");
    if is_cloud && gov.local_only_ai {
        return Err(bad("kalantra.gen.generate", "Local-Only AI Mode is active in Settings & Security; switch to a local provider or disable Local-Only AI."));
    }
    let op_cost = if !is_cloud {
        0.0
    } else if operation.eq_ignore_ascii_case("Upscale") || operation.eq_ignore_ascii_case("StemSplit") {
        2.0
    } else {
        1.5
    };
    let spent_so_far: f64 = s.project.studio.gen_jobs.iter().map(|j| j.cost_credits).sum();
    if is_cloud && spent_so_far + op_cost > gov.monthly_budget_usd {
        return Err(bad(
            "kalantra.gen.generate",
            format!("Monthly AI spend cap (${:.2}) exceeded (spent ${spent_so_far:.2}, job ${op_cost:.2}).", gov.monthly_budget_usd),
        ));
    }

    let modality = match modality_str.to_ascii_lowercase().as_str() {
        "video" => GenModality::Video,
        "music" => GenModality::Music,
        "voiceover" | "speech" => GenModality::Voiceover,
        "fill" | "generativefill" => GenModality::GenerativeFill,
        _ => GenModality::Image,
    };

    let locked_styles: Vec<StyleProfile> = s.project.studio.style_profiles.iter().filter(|sp| sp.locked).cloned().collect();
    let style_ids: Vec<u64> = locked_styles.iter().map(|sp| sp.id).collect();
    let style_notes: String = locked_styles.iter().map(|sp| format!("{} {}", sp.name, sp.reference_notes)).collect::<Vec<_>>().join(" ");
    let effective_prompt = if operation.eq_ignore_ascii_case("Translate") || operation.eq_ignore_ascii_case("Dub") {
        translate_simple(&prompt, target_lang)
    } else if !emotion.eq_ignore_ascii_case("Neutral") && modality == GenModality::Voiceover {
        format!("[{emotion}] {prompt}")
    } else {
        prompt.clone()
    };

    if insert && s.active_sequence().is_none() {
        let _ = s.execute("file.newSequence", json!({"name": "Sequence 01", "width": 1920, "height": 1080, "fps": 29.97}));
    }

    let mut output_item: Option<u64> = existing_item;
    let mut stem_items: Vec<u64> = Vec::new();

    // Voiceover / Speech operations route through Kalantra's built-in TTS engine when available.
    if output_item.is_none()
        && modality == GenModality::Voiceover
        && s.active_sequence().is_some()
        && let Ok(res) = s.execute("tts.create", json!({"text": effective_prompt, "insert": insert}))
    {
        output_item = res.get("item").and_then(Value::as_u64);
    }

    if output_item.is_none() {
        let (mut w, mut h) = match aspect.as_str() {
            "9:16" => (1080u32, 1920u32),
            "1:1" => (1080, 1080),
            "2.39:1" => (1920, 804),
            _ => (1920, 1080),
        };
        if operation.eq_ignore_ascii_case("Upscale") {
            w = (w * 2).min(3840);
            h = (h * 2).min(2160);
        } else if operation.eq_ignore_ascii_case("Outpaint") {
            w = (w + w / 4).min(3840);
        }
        let seed = prompt_hash(&format!("{effective_prompt}:{operation}:{style_notes}:{}", s.project.next_id));
        let palette = palette_from_prompt(&effective_prompt, &style_notes);
        let ticks = Tick((duration_sec * TICKS_PER_SECOND as f64).round() as i64);
        let pool = s.media.clone();
        let seq_id = s.state.active_sequence;
        let playhead = s.playhead();

        if modality == GenModality::Music && operation.eq_ignore_ascii_case("StemSplit") {
            let stems = [(1u8, "Drums"), (2, "Bass"), (3, "Harmony"), (4, "Melody")];
            let base_hz = 110.0 + (seed % 90) as f32;
            let ids = s.edit("Generate Music Stems", |proj, _| {
                let mut created = Vec::new();
                for (mode, stem_name) in stems {
                    let label = format!("AI_Stem_{stem_name}_{}", proj.next_id);
                    let src = GeneratorSource::new(
                        Generator::GenerativeAudio { seed: seed.wrapping_add(u64::from(mode)), base_hz, tempo_bpm, stem_mode: mode, label: label.clone() },
                        1920,
                        1080,
                        FrameRate::FPS_23_976,
                        ticks,
                    );
                    let id = crate::demo::add_generator(proj, &pool, src, &label, Label::Caribbean, None);
                    created.push(id.0);
                }
                if insert
                    && let Some(sid) = seq_id
                    && let Some(first_id) = created.first().copied()
                {
                    place_generated_item(proj, sid, ItemId(first_id), "AI_Stem_Drums", TrackKind::Audio, playhead, ticks);
                }
                Ok(created)
            })?;
            output_item = ids.first().copied();
            stem_items = ids;
        } else {
            let short_name = format!("AI_{}_{}_{}", modality_str, operation, s.project.next_id);
            let generator = match modality {
                GenModality::Music | GenModality::Voiceover => Generator::GenerativeAudio {
                    seed,
                    base_hz: if modality == GenModality::Voiceover { 165.0 } else { 130.0 + (seed % 110) as f32 },
                    tempo_bpm,
                    stem_mode: 0,
                    label: short_name.clone(),
                },
                _ => Generator::GenerativeVisual {
                    seed,
                    palette,
                    motion: match modality {
                        GenModality::Image => if operation.eq_ignore_ascii_case("Variation") { 0.05 } else { 0.0 },
                        GenModality::GenerativeFill => 0.4,
                        GenModality::Video => 1.2,
                        _ => 0.5,
                    },
                    label: short_name.clone(),
                    has_alpha: modality == GenModality::GenerativeFill,
                },
            };
            let src = GeneratorSource::new(generator, w, h, FrameRate::FPS_23_976, ticks);
            let item_id = s.edit("Generate AI Media Asset", |proj, _| {
                let id = crate::demo::add_generator(proj, &pool, src, &short_name, Label::Violet, None);
                if insert && let Some(sid) = seq_id {
                    let track_kind = if matches!(modality, GenModality::Music | GenModality::Voiceover) {
                        TrackKind::Audio
                    } else {
                        TrackKind::Video
                    };
                    place_generated_item(proj, sid, id, &short_name, track_kind, playhead, ticks);
                }
                Ok(id)
            })?;
            output_item = Some(item_id.0);
        }
    }

    let c2pa = s.project.studio.governance.c2pa_disclosure_default;
    let job_id = s.edit("Record Generative Media Provenance", |proj, _| {
        let id = proj.studio.alloc_studio_id();
        let style_tag = if style_ids.is_empty() { "None".into() } else { format!("{} locked profile(s)", style_ids.len()) };
        proj.studio.gen_jobs.push(GenMediaJob {
            id,
            modality,
            operation: operation.clone(),
            prompt: effective_prompt,
            provider: provider.clone(),
            model: model.clone(),
            aspect,
            duration_sec,
            cost_credits: op_cost,
            status: "Completed".into(),
            provenance: format!("Op: {operation} | Provider: {provider} | Model: {model} | Style: {style_tag} | C2PA: {c2pa} | Asset: {:?}", output_item),
            rights_status: "Approved".into(),
            ai_disclosed: c2pa,
            parent_job,
            style_profile_ids: style_ids,
            output_item,
            stem_items: stem_items.clone(),
            created_unix: unix_now(),
        });
        Ok(id)
    })?;
    Ok(json!({"job": job_id, "item": output_item, "stems": stem_items, "operation": operation}))
}

fn gen_add_style(s: &mut Session, p: &Value) -> Result<Value> {
    let name = str_p(p, "name").ok_or_else(|| bad("kalantra.gen.addStyleProfile", "`name` is required"))?.to_string();
    let kind = str_p(p, "kind").unwrap_or("VisualStyle").to_string();
    let reference_notes = str_p(p, "notes").unwrap_or("").to_string();
    let weight = p.get("weight").and_then(Value::as_f64).unwrap_or(0.8).clamp(0.0, 1.0);
    let id = s.edit("Add Generative Style Profile", |proj, _| {
        let id = proj.studio.alloc_studio_id();
        proj.studio.style_profiles.push(StyleProfile { id, name, kind, reference_notes, locked: true, weight });
        Ok(id)
    })?;
    Ok(json!({"id": id}))
}

fn gen_toggle_style_lock(s: &mut Session, p: &Value) -> Result<Value> {
    let id = u64_p(p, "id").ok_or_else(|| bad("kalantra.gen.toggleStyleLock", "`id` is required"))?;
    let locked = s.edit("Toggle Style Profile Lock", |proj, _| {
        let sp = proj.studio.style_profiles.iter_mut().find(|x| x.id == id).ok_or_else(|| bad("kalantra.gen.toggleStyleLock", "profile not found"))?;
        sp.locked = bool_p(p, "locked").unwrap_or(!sp.locked);
        if let Some(w) = p.get("weight").and_then(Value::as_f64) {
            sp.weight = w.clamp(0.0, 1.0);
        }
        Ok(sp.locked)
    })?;
    Ok(json!({"id": id, "locked": locked}))
}

fn gen_save_prompt_template(s: &mut Session, p: &Value) -> Result<Value> {
    let name = str_p(p, "name").ok_or_else(|| bad("kalantra.gen.savePromptTemplate", "`name` is required"))?.trim().to_string();
    let prompt = str_p(p, "prompt").ok_or_else(|| bad("kalantra.gen.savePromptTemplate", "`prompt` is required"))?.trim().to_string();
    let weight = p.get("weight").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.1, 2.0);
    let modality = match str_p(p, "modality").unwrap_or("Image").to_ascii_lowercase().as_str() {
        "video" => GenModality::Video,
        "music" => GenModality::Music,
        "voiceover" => GenModality::Voiceover,
        "fill" | "generativefill" => GenModality::GenerativeFill,
        _ => GenModality::Image,
    };
    let (id, version) = s.edit("Save Prompt Template", |proj, _| {
        if let Some(existing) = proj.studio.prompt_templates.iter_mut().find(|t| t.name.eq_ignore_ascii_case(&name)) {
            existing.prompt = prompt;
            existing.weight = weight;
            existing.version += 1;
            return Ok((existing.id, existing.version));
        }
        let id = proj.studio.alloc_studio_id();
        proj.studio.prompt_templates.push(PromptTemplate { id, name, modality, prompt, version: 1, weight });
        Ok((id, 1))
    })?;
    Ok(json!({"id": id, "version": version}))
}

fn gen_govern_job(s: &mut Session, p: &Value) -> Result<Value> {
    let id = u64_p(p, "id").ok_or_else(|| bad("kalantra.gen.governJob", "`id` is required"))?;
    let rights = str_p(p, "rights").map(str::to_string);
    let disclosed = bool_p(p, "disclosed");
    s.edit("Update Generative Rights & Disclosure", |proj, _| {
        let job = proj.studio.gen_jobs.iter_mut().find(|j| j.id == id).ok_or_else(|| bad("kalantra.gen.governJob", "job not found"))?;
        if let Some(r) = rights {
            job.rights_status = r;
        }
        if let Some(d) = disclosed {
            job.ai_disclosed = d;
        }
        Ok(())
    })?;
    Ok(json!({"id": id}))
}

fn gen_timeline_action(s: &mut Session, p: &Value) -> Result<Value> {
    let job_id = u64_p(p, "id").ok_or_else(|| bad("kalantra.gen.timelineAction", "`id` is required"))?;
    let action = str_p(p, "action").unwrap_or("insert");
    let job = s.project.studio.gen_jobs.iter().find(|j| j.id == job_id).cloned().ok_or_else(|| bad("kalantra.gen.timelineAction", "job not found"))?;
    let item_id = job.output_item.map(ItemId).ok_or_else(|| bad("kalantra.gen.timelineAction", "job has no output item"))?;
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    let playhead = s.playhead();
    let ticks = Tick((job.duration_sec * TICKS_PER_SECOND as f64).round() as i64);
    let track_kind = if matches!(job.modality, GenModality::Music | GenModality::Voiceover) {
        TrackKind::Audio
    } else {
        TrackKind::Video
    };
    s.edit("Generative Timeline Integration", |proj, st| {
        if action.eq_ignore_ascii_case("replace")
            && let Some(sel) = st.selection.first().copied()
            && let Some(seq) = proj.sequence_mut(seq_id)
            && let Some((_, item)) = seq.find_item_mut(sel)
        {
            item.item = item_id;
            item.name = format!("Gen_{}_{}", job.operation, job.id);
            return Ok(());
        }
        place_generated_item(proj, seq_id, item_id, &format!("Gen_{}_{}", job.operation, job.id), track_kind, playhead, ticks);
        Ok(())
    })?;
    Ok(json!({"job": job_id, "action": action}))
}

/// The clip a studio command changes when none is named: the selected one, and never another.
/// (It used to take the first clip on the timeline, or place or generate one, and change that.)
fn ensure_editable_clip(s: &mut Session) -> Option<u64> {
    s.state.selection.first().map(|c| c.0)
}

fn project_set_metadata(s: &mut Session, p: &Value) -> Result<Value> {
    s.edit("Update Project Metadata", |proj, _| {
        if let Some(v) = str_p(p, "director") {
            proj.studio.project_meta.director = v.to_string();
        }
        if let Some(v) = str_p(p, "client") {
            proj.studio.project_meta.client = v.to_string();
        }
        if let Some(v) = str_p(p, "productionCode") {
            proj.studio.project_meta.production_code = v.to_string();
        }
        if let Some(v) = str_p(p, "reelPrefix") {
            proj.studio.project_meta.reel_prefix = v.to_string();
        }
        if let Some(v) = str_p(p, "namingPattern") {
            proj.studio.project_meta.naming_pattern = v.to_string();
        }
        Ok(())
    })?;
    Ok(json!({"updated": true}))
}

fn project_verify(s: &mut Session, _p: &Value) -> Result<Value> {
    let mut offline_count = 0usize;
    let mut media_count = 0usize;
    for item in s.project.items.values() {
        if let ItemKind::Media(m) = &item.kind {
            media_count += 1;
            if m.offline {
                offline_count += 1;
            }
        }
    }
    let seq_errors: usize = s.project.sequences().filter_map(|it| match &it.kind {
        ItemKind::Sequence(q) => Some(usize::from(q.check().is_err())),
        _ => None,
    }).sum();
    Ok(json!({
        "healthy": offline_count == 0 && seq_errors == 0,
        "mediaCount": media_count,
        "offlineMedia": offline_count,
        "sequenceErrors": seq_errors,
    }))
}

fn snapshot_compare(s: &mut Session, p: &Value) -> Result<Value> {
    let a_id = u64_p(p, "a").ok_or_else(|| bad("kalantra.snapshot.compare", "`a` is required"))?;
    let b_id = u64_p(p, "b");
    let a = s.project.studio.revisions.iter().find(|r| r.id == a_id).ok_or_else(|| bad("kalantra.snapshot.compare", "revision A not found"))?;
    let (b_label, b_seqs, b_clips) = if let Some(bid) = b_id
        && let Some(b) = s.project.studio.revisions.iter().find(|r| r.id == bid)
    {
        (b.label.clone(), b.sequence_count as isize, b.clip_count as isize)
    } else {
        let cur_seqs = s.project.sequences().count() as isize;
        let cur_clips: usize = s.project.sequences().filter_map(|it| match &it.kind {
            ItemKind::Sequence(q) => Some(q.all_tracks().map(|t| t.items.len()).sum::<usize>()),
            _ => None,
        }).sum();
        ("Current Live Project".into(), cur_seqs, cur_clips as isize)
    };
    Ok(json!({
        "a": a.label,
        "b": b_label,
        "deltaSequences": b_seqs - a.sequence_count as isize,
        "deltaClips": b_clips - a.clip_count as isize,
    }))
}

fn media_set_meta(s: &mut Session, p: &Value) -> Result<Value> {
    let item = u64_p(p, "item").ok_or_else(|| bad("kalantra.media.setMeta", "`item` is required"))?;
    s.edit("Update Media Production Metadata", |proj, _| {
        let m = proj.studio.media_meta.entry(item).or_default();
        if let Some(v) = str_p(p, "reel") { m.reel = v.into(); }
        if let Some(v) = str_p(p, "roll") { m.roll = v.into(); }
        if let Some(v) = str_p(p, "scene") { m.scene = v.into(); }
        if let Some(v) = str_p(p, "take") { m.take = v.into(); }
        if let Some(v) = str_p(p, "slate") { m.slate = v.into(); }
        if let Some(v) = str_p(p, "soundRoll") { m.sound_roll = v.into(); }
        if let Some(v) = str_p(p, "cameraLut") { m.camera_lut = v.into(); }
        if let Some(v) = str_p(p, "lens") { m.lens_info = v.into(); }
        if let Some(v) = str_p(p, "debayer") { m.debayer_quality = v.into(); }
        if let Some(v) = p.get("rawExposure").and_then(Value::as_f64) { m.raw_exposure = v as f32; }
        if let Some(v) = p.get("rawWb").and_then(Value::as_f64) { m.raw_wb = v as f32; }
        Ok(())
    })?;
    Ok(json!({"item": item}))
}

fn media_add_watch_folder(s: &mut Session, p: &Value) -> Result<Value> {
    let folder = str_p(p, "folder").ok_or_else(|| bad("kalantra.media.addWatchFolder", "`folder` is required"))?.trim().to_string();
    if folder.is_empty() {
        return Err(bad("kalantra.media.addWatchFolder", "`folder` must not be empty"));
    }
    s.edit("Add Watch Folder", |proj, _| {
        if !proj.studio.watch_folders.iter().any(|f| f == &folder) {
            proj.studio.watch_folders.push(folder.clone());
        }
        Ok(())
    })?;
    Ok(json!({"folder": folder}))
}

fn review_set_role(s: &mut Session, p: &Value) -> Result<Value> {
    let name = str_p(p, "name").ok_or_else(|| bad("kalantra.review.setRole", "`name` is required"))?.trim().to_string();
    let role = str_p(p, "role").unwrap_or("Reviewer").to_string();
    let can_download = bool_p(p, "canDownload").unwrap_or(true);
    let restricted = bool_p(p, "restricted").unwrap_or(false);
    let expires_label = str_p(p, "expires").unwrap_or("Never").to_string();
    let id = s.edit("Update Collaborator Role", |proj, _| {
        if let Some(existing) = proj.studio.collaborators.iter_mut().find(|c| c.name.eq_ignore_ascii_case(&name)) {
            existing.role = role;
            existing.can_download = can_download;
            existing.restricted = restricted;
            existing.expires_label = expires_label;
            return Ok(existing.id);
        }
        let id = proj.studio.alloc_studio_id();
        proj.studio.collaborators.push(CollaboratorRole { id, name, role, can_download, restricted, expires_label });
        Ok(id)
    })?;
    Ok(json!({"id": id}))
}

fn effects_save_macro(s: &mut Session, p: &Value) -> Result<Value> {
    let name = str_p(p, "name").ok_or_else(|| bad("kalantra.effects.saveMacro", "`name` is required"))?.trim().to_string();
    let category = str_p(p, "category").unwrap_or("Custom").to_string();
    let clip = target_clip(s, p)?;
    let seq = s.active_sequence().ok_or(EngineError::NoSequence)?;
    let (_, item) = seq.find_item(clip).ok_or_else(|| bad("kalantra.effects.saveMacro", "clip not found"))?;
    let effect_ids: Vec<String> = item.effects.iter().filter(|e| !matches!(e.effect.as_str(), "motion" | "opacity" | "volume")).map(|e| e.effect.clone()).collect();
    let id = s.edit("Save Effect Macro", |proj, _| {
        let id = proj.studio.alloc_studio_id();
        proj.studio.effect_macros.push(EffectMacro { id, name, category, effect_ids: effect_ids.clone(), favorite: true });
        Ok(id)
    })?;
    Ok(json!({"id": id, "effects": effect_ids}))
}

fn color_save_look(s: &mut Session, p: &Value) -> Result<Value> {
    let name = str_p(p, "name").ok_or_else(|| bad("kalantra.color.saveLook", "`name` is required"))?.trim().to_string();
    let exposure = p.get("exposure").and_then(Value::as_f64).unwrap_or(0.0);
    let contrast = p.get("contrast").and_then(Value::as_f64).unwrap_or(15.0);
    let temperature = p.get("temperature").and_then(Value::as_f64).unwrap_or(10.0);
    let tint = p.get("tint").and_then(Value::as_f64).unwrap_or(0.0);
    let saturation = p.get("saturation").and_then(Value::as_f64).unwrap_or(105.0);
    let id = s.edit("Save Color Look Preset", |proj, _| {
        let id = proj.studio.alloc_studio_id();
        proj.studio.color_looks.push(ColorLookPreset { id, name, exposure, contrast, temperature, tint, saturation });
        Ok(id)
    })?;
    Ok(json!({"id": id}))
}

fn color_apply_look(s: &mut Session, p: &Value) -> Result<Value> {
    let id = u64_p(p, "id").ok_or_else(|| bad("kalantra.color.applyLook", "`id` is required"))?;
    let look = s.project.studio.color_looks.iter().find(|l| l.id == id).cloned().ok_or_else(|| bad("kalantra.color.applyLook", "look not found"))?;
    let clip = target_clip(s, p)?;
    let _ = s.execute("effects.apply", json!({"clips": [clip.0], "effect": "lumetri"}));
    for (param, val) in [
        ("exposure", look.exposure),
        ("contrast", look.contrast),
        ("temperature", look.temperature),
        ("tint", look.tint),
        ("saturation", look.saturation),
    ] {
        let _ = s.execute("effects.setParam", json!({"clip": clip.0, "effect": "lumetri", "param": param, "value": val}));
    }
    Ok(json!({"applied": look.name}))
}

fn script_auto_breakdown(s: &mut Session, _p: &Value) -> Result<Value> {
    let blocks = s.project.studio.screenplay.blocks.clone();
    let mut scenes = std::collections::BTreeSet::new();
    let mut chars = std::collections::BTreeSet::new();
    for b in &blocks {
        scenes.insert(b.scene_tag.clone());
        if b.kind == "Character" {
            chars.insert(b.text.trim().to_string());
        }
    }
    Ok(json!({
        "scenes": scenes.into_iter().collect::<Vec<_>>(),
        "characters": chars.into_iter().collect::<Vec<_>>(),
        "blockCount": blocks.len(),
    }))
}

fn storyboard_from_script(s: &mut Session, _p: &Value) -> Result<Value> {
    let blocks = s.project.studio.screenplay.blocks.clone();
    if blocks.is_empty() {
        return Err(bad("kalantra.storyboard.generateFromScript", "add screenplay blocks first"));
    }
    let created = s.edit("Generate Storyboard From Script", |proj, _| {
        let mut count = 0usize;
        let mut scene_num = 1usize;
        for b in &blocks {
            if b.kind == "SceneHeading" || b.kind == "Action" {
                let id = proj.studio.alloc_studio_id();
                let title = b.text.lines().next().unwrap_or("Scene Shot").chars().take(48).collect::<String>();
                proj.studio.screenplay.storyboard.push(StoryboardPanel {
                    id,
                    scene_number: if b.scene_tag.is_empty() { scene_num.to_string() } else { b.scene_tag.clone() },
                    shot_number: format!("{}", count + 1),
                    title,
                    camera_angle: "Eye Level".into(),
                    shot_size: if b.kind == "SceneHeading" { "Wide" } else { "Medium Shot" }.into(),
                    duration_sec: b.est_seconds.max(2.0),
                    notes: b.text.clone(),
                    annotation: String::new(),
                    approved: false,
                    linked_item: None,
                    color_hex: "#1e4ed8".into(),
                });
                count += 1;
                if b.kind == "SceneHeading" {
                    scene_num += 1;
                }
            }
        }
        Ok(count)
    })?;
    Ok(json!({"created": created}))
}

fn export_queue_job(s: &mut Session, p: &Value) -> Result<Value> {
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    let seq_name = s.project.item(seq_id).map(|i| i.name.clone()).unwrap_or_else(|| "Master".into());
    let preset = str_p(p, "preset").unwrap_or("H.264 High Quality").to_string();
    let aspect = str_p(p, "aspect").unwrap_or("16:9").to_string();
    let watermarked = bool_p(p, "watermarked").unwrap_or(false);
    let id = s.edit("Queue Delivery Job", |proj, _| {
        let id = proj.studio.alloc_studio_id();
        proj.studio.export_queue.push(ExportQueueItem {
            id,
            sequence_name: seq_name,
            preset,
            aspect,
            // A plan for a delivery: nothing is rendered until it is exported in Export mode.
            status: "Not exported yet".into(),
            checksum: String::new(),
            watermarked,
        });
        Ok(id)
    })?;
    Ok(json!({"id": id}))
}

/// One copy of the open sequence per delivery shape (16:9, 9:16, 1:1, 4:5), with the same clips at
/// the new frame size, listed for delivery as not exported yet. One undo step.
fn export_build_versions(s: &mut Session, _p: &Value) -> Result<Value> {
    const CMD: &str = "kalantra.export.buildVersions";
    let master = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    let master_name = s.project.item(master).map(|i| i.name.clone()).ok_or_else(|| bad(CMD, "the open sequence is missing"))?;
    let created = s.edit("Build Delivery Versions", |proj, _| {
        let mut created = Vec::new();
        for (label, aspect, w, h) in [
            ("16x9", "16:9", 1920, 1080),
            ("9x16", "9:16", 1080, 1920),
            ("1x1", "1:1", 1080, 1080),
            ("4x5", "4:5", 1080, 1350),
        ] {
            let name = format!("{master_name} {label}");
            let Some(copy) = proj.duplicate_item(master) else { continue };
            copy.name = name.clone();
            let id = copy.id;
            if let Some(seq) = proj.sequence_mut(id) {
                seq.settings.width = w;
                seq.settings.height = h;
            }
            let qid = proj.studio.alloc_studio_id();
            proj.studio.export_queue.push(ExportQueueItem {
                id: qid,
                sequence_name: name.clone(),
                preset: "H.264 High Quality".into(),
                aspect: aspect.into(),
                status: "Not exported yet".into(),
                checksum: String::new(),
                watermarked: false,
            });
            created.push(json!({"sequence": id.0, "name": name, "aspect": aspect, "width": w, "height": h}));
        }
        Ok(created)
    })?;
    Ok(json!({"versions": created}))
}

fn settings_update_policy(s: &mut Session, p: &Value) -> Result<Value> {
    s.edit("Update Kalantra AI & Security Policy", |proj, _| {
        let g = &mut proj.studio.governance;
        if let Some(v) = bool_p(p, "localOnlyAi") { g.local_only_ai = v; }
        if let Some(v) = bool_p(p, "localOnlyProject") { g.local_only_project = v; }
        if let Some(v) = bool_p(p, "cloudConsent") { g.cloud_consent_granted = v; }
        if let Some(v) = bool_p(p, "trainingOptOut") { g.training_opt_out = v; }
        if let Some(v) = bool_p(p, "faceConsent") { g.face_search_consent = v; }
        if let Some(v) = bool_p(p, "voiceConsent") { g.voice_clone_consent = v; }
        if let Some(v) = bool_p(p, "c2paDefault") { g.c2pa_disclosure_default = v; }
        if let Some(v) = bool_p(p, "dryRunDefault") { g.dry_run_default = v; }
        if let Some(v) = bool_p(p, "stepByStep") { g.step_by_step_default = v; }
        if let Some(v) = bool_p(p, "crossMemory") { g.cross_project_memory = v; }
        if let Some(v) = bool_p(p, "encryptedPackage") { g.encrypted_package = v; }
        if let Some(v) = p.get("monthlyBudget").and_then(Value::as_f64) { g.monthly_budget_usd = v.max(0.0); }
        if let Some(v) = p.get("autopilotSpend").and_then(Value::as_f64) { g.autopilot_spend_limit_usd = v.max(0.0); }
        Ok(())
    })?;
    Ok(json!({"updated": true}))
}

fn qc_run(s: &mut Session, _p: &Value) -> Result<Value> {
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    let seq = s.active_sequence().ok_or(EngineError::NoSequence)?.clone();
    let mut issues = Vec::new();
    let mut black_frames = 0usize;
    let mut frozen_frames = 0usize;

    // Check video track gaps (potential unintended black frames) and still/long static holds
    if let Some(v1) = seq.video_tracks.first() {
        let mut cursor = Tick::ZERO;
        for item in &v1.items {
            if item.start > cursor {
                black_frames += 1;
                issues.push(QcIssue {
                    kind: "BlackFrameGap".into(),
                    severity: "Warn".into(),
                    time_ticks: cursor.0,
                    message: format!("Gap before `{}` may output black frames.", item.name),
                });
            }
            if let Some(proj_item) = s.project.item(item.item)
                && matches!(&proj_item.kind, ItemKind::Media(m) if m.info.kind == kalantra_media::MediaKind::Still)
                && item.duration > Tick(5 * TICKS_PER_SECOND)
            {
                frozen_frames += 1;
                issues.push(QcIssue {
                    kind: "StaticHold".into(),
                    severity: "Info".into(),
                    time_ticks: item.start.0,
                    message: format!("Still/frozen clip `{}` exceeds 5s.", item.name),
                });
            }
            cursor = cursor.max(item.end());
        }
    }

    // Check captions for overlaps and reading speed (> 22 chars/sec)
    let mut caption_issues = 0usize;
    for ct in &seq.caption_tracks {
        for pair in ct.captions.windows(2) {
            if pair[0].end() > pair[1].start {
                caption_issues += 1;
                issues.push(QcIssue {
                    kind: "CaptionOverlap".into(),
                    severity: "Warn".into(),
                    time_ticks: pair[1].start.0,
                    message: "Overlapping caption timing detected.".into(),
                });
            }
        }
        for cap in &ct.captions {
            let secs = (cap.duration.0 as f64 / TICKS_PER_SECOND as f64).max(0.1);
            let cps = cap.text.chars().count() as f64 / secs;
            if cps > 22.0 {
                caption_issues += 1;
                issues.push(QcIssue {
                    kind: "CaptionReadingSpeed".into(),
                    severity: "Warn".into(),
                    time_ticks: cap.start.0,
                    message: format!("Caption reading speed high ({cps:.1} chars/s)."),
                });
            }
        }
    }

    // Measure audio loudness across sequence mix (bounded sample probe)
    let (integrated_lufs, true_peak_db) = measure_sequence_audio(s, &seq);
    if true_peak_db > -1.0 {
        issues.push(QcIssue {
            kind: "TruePeakExceeds".into(),
            severity: "Warn".into(),
            time_ticks: 0,
            message: format!("True peak {true_peak_db:.1} dBTP exceeds -1.0 dBTP broadcast ceiling."),
        });
    }

    let passed = black_frames == 0 && caption_issues == 0 && true_peak_db <= -1.0;
    let seq_name = s.project.item(seq_id).map(|i| i.name.clone()).unwrap_or_else(|| "Sequence".into());

    let report_id = s.edit("Run Technical QC Scan", |proj, _| {
        let id = proj.studio.alloc_studio_id();
        proj.studio.qc_reports.push(QcReport {
            id,
            sequence_name: seq_name.clone(),
            timestamp_unix: unix_now(),
            integrated_lufs,
            true_peak_db,
            black_frames,
            frozen_frames,
            caption_issues,
            passed,
            // No digest: nothing is rendered to hash (the earlier one was made of the ids).
            sha256: String::new(),
            issues: issues.clone(),
        });
        Ok(id)
    })?;
    Ok(json!({
        "id": report_id,
        "passed": passed,
        "blackFrames": black_frames,
        "frozenFrames": frozen_frames,
        "captionIssues": caption_issues,
        "integratedLufs": integrated_lufs,
        "truePeakDb": true_peak_db,
    }))
}

fn measure_sequence_audio(s: &Session, seq: &kalantra_project::Sequence) -> (f64, f64) {
    let mut peak = 0.0f32;
    let mut sum_sq = 0.0f64;
    let mut samples = 0usize;
    let rate = seq.settings.sample_rate.max(8000);
    let max_probe_secs = 4.0f64.min(seq.duration().0 as f64 / TICKS_PER_SECOND as f64);
    if max_probe_secs <= 0.0 {
        return (-24.0, -60.0);
    }
    let chunk = (rate as usize / 2).max(1);
    let provider = s.media.full_res_provider(s.project.clone(), s.services.clone());
    let buf = kalantra_render::audio::mix_sequence(&s.project, seq, 0, chunk, &provider);
    for ch in &buf.channels {
        for &sample in ch {
            let a = sample.abs();
            if a > peak {
                peak = a;
            }
            sum_sq += f64::from(sample) * f64::from(sample);
            samples += 1;
        }
    }
    let peak_db = if peak > 1e-6 { 20.0 * f64::from(peak).log10() } else { -70.0 };
    let rms = if samples > 0 { (sum_sq / samples as f64).sqrt() } else { 0.0 };
    let lufs = if rms > 1e-6 { -0.691 + 20.0 * rms.log10() } else { -70.0 };
    (lufs, peak_db)
}

fn ui_navigate(s: &mut Session, p: &Value) -> Result<Value> {
    let proj = std::sync::Arc::make_mut(&mut s.project);
    if let Some(page) = str_p(p, "page") {
        proj.studio.ui_queue.push(format!("page:{page}"));
    }
    if let Some(tab) = str_p(p, "tab") {
        proj.studio.ui_queue.push(format!("tab:{tab}"));
    }
    if let Some(action) = str_p(p, "action") {
        proj.studio.ui_queue.push(action.to_string());
    }
    Ok(json!({"queued": true}))
}

fn clip_crop(s: &mut Session, p: &Value) -> Result<Value> {
    let ensured = ensure_editable_clip(s);
    let clip = target_clip(s, p).ok().or_else(|| ensured.map(ClipId)).ok_or_else(|| bad("kalantra.clip.crop", "select a clip first"))?;
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    let left = p.get("left").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 99.0);
    let top = p.get("top").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 99.0);
    let right = p.get("right").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 99.0);
    let bottom = p.get("bottom").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 99.0);
    let feather = p.get("feather").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 200.0);
    let zoom = bool_p(p, "zoom").unwrap_or(true);
    s.edit("Crop Clip", |proj, _| {
        let Some(seq) = proj.sequence_mut(seq_id) else {
            return Err(EngineError::NoSequence);
        };
        let Some((_, item)) = seq.find_item_mut(clip) else {
            return Err(bad("kalantra.clip.crop", "clip not found"));
        };
        if !item.effects.iter().any(|e| e.effect == "crop")
            && let Some(def) = find_effect("crop")
        {
            item.effects.push(def.instance());
        }
        if let Some(eff) = item.effects.iter_mut().find(|e| e.effect == "crop") {
            for (k, v) in [("left", left), ("top", top), ("right", right), ("bottom", bottom), ("feather", feather)] {
                if let Some(prm) = eff.param_mut(k) {
                    prm.value = ParamValue::Float(v);
                }
            }
            if let Some(prm) = eff.param_mut("zoom") {
                prm.value = ParamValue::Bool(zoom);
            }
        }
        Ok(())
    })?;
    Ok(json!({"clip": clip.0, "left": left, "top": top, "right": right, "bottom": bottom}))
}

fn vfx_apply_chroma_key(s: &mut Session, p: &Value) -> Result<Value> {
    let ensured = ensure_editable_clip(s);
    let clip = target_clip(s, p).ok().or_else(|| ensured.map(ClipId)).ok_or_else(|| bad("kalantra.vfx.applyChromaKey", "select a clip first"))?;
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    let col_arr = p.get("color").and_then(Value::as_array);
    let color = [
        col_arr.and_then(|a| a.first()).and_then(Value::as_f64).unwrap_or(0.0) as f32,
        col_arr.and_then(|a| a.get(1)).and_then(Value::as_f64).unwrap_or(0.69) as f32,
        col_arr.and_then(|a| a.get(2)).and_then(Value::as_f64).unwrap_or(0.25) as f32,
        1.0f32,
    ];
    let tolerance = p.get("tolerance").and_then(Value::as_f64).unwrap_or(48.0).clamp(0.0, 100.0);
    let soften = p.get("soften").and_then(Value::as_f64).unwrap_or(15.0).clamp(0.0, 100.0);
    let choke = p.get("choke").and_then(Value::as_f64).unwrap_or(8.0).clamp(0.0, 100.0);
    let transparency = p.get("transparency").and_then(Value::as_f64).unwrap_or(52.0).clamp(0.0, 100.0);
    let highlight = p.get("highlight").and_then(Value::as_f64).unwrap_or(15.0).clamp(0.0, 100.0);
    let shadow = p.get("shadow").and_then(Value::as_f64).unwrap_or(45.0).clamp(0.0, 100.0);
    let output = u64_p(p, "output").unwrap_or(0).min(2) as u32;
    s.edit("Apply Ultra Chroma Key", |proj, _| {
        {
            let graph = ensure_graph(proj, clip);
            if !graph.nodes.iter().any(|n| n.kind == VfxNodeKind::ChromaKey) {
                let id = graph.next_node_id.max(1);
                graph.next_node_id = id + 1;
                graph.nodes.push(VfxNode {
                    id,
                    kind: VfxNodeKind::ChromaKey,
                    label: "GreenScreenKeyer".into(),
                    pos: [230.0, 150.0],
                    enabled: true,
                    params: default_params_for_node(VfxNodeKind::ChromaKey),
                });
            }
        }
        let Some(seq) = proj.sequence_mut(seq_id) else {
            return Err(EngineError::NoSequence);
        };
        let Some((_, item)) = seq.find_item_mut(clip) else {
            return Err(bad("kalantra.vfx.applyChromaKey", "clip not found"));
        };
        if !item.effects.iter().any(|e| e.effect == "ultra_key")
            && let Some(def) = find_effect("ultra_key")
        {
            item.effects.push(def.instance());
        }
        if let Some(eff) = item.effects.iter_mut().find(|e| e.effect == "ultra_key") {
            if let Some(prm) = eff.param_mut("key_color") {
                prm.value = ParamValue::Color(color);
            }
            if let Some(prm) = eff.param_mut("output") {
                prm.value = ParamValue::Choice(output);
            }
            for (k, v) in [
                ("tolerance", tolerance),
                ("soften", soften),
                ("choke", choke),
                ("transparency", transparency),
                ("highlight", highlight),
                ("shadow", shadow),
            ] {
                if let Some(prm) = eff.param_mut(k) {
                    prm.value = ParamValue::Float(v);
                }
            }
        }
        Ok(())
    })?;
    Ok(json!({"clip": clip.0, "tolerance": tolerance, "soften": soften, "choke": choke}))
}

fn ensure_seq(s: &mut Session) {
    if s.active_sequence().is_none() {
        let _ = s.execute("file.newSequence", json!({"name": "Sequence 01", "width": 1920, "height": 1080, "fps": 29.97}));
    }
}

fn color_set_params(s: &mut Session, p: &Value) -> Result<Value> {
    let ensured = ensure_editable_clip(s);
    let clip = target_clip(s, p).ok().or_else(|| ensured.map(ClipId)).ok_or_else(|| bad("kalantra.color.setParams", "select a clip first"))?;
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    s.edit("Adjust Color Grading", |proj, _| {
        let Some(seq) = proj.sequence_mut(seq_id) else {
            return Err(EngineError::NoSequence);
        };
        let Some((_, item)) = seq.find_item_mut(clip) else {
            return Err(bad("kalantra.color.setParams", "clip not found"));
        };
        if !item.effects.iter().any(|e| e.effect == "lumetri")
            && let Some(def) = find_effect("lumetri")
        {
            item.effects.push(def.instance());
        }
        if let Some(eff) = item.effects.iter_mut().find(|e| e.effect == "lumetri") {
            for (json_k, param_k) in [
                ("exposure", "exposure"),
                ("contrast", "contrast"),
                ("temperature", "temperature"),
                ("tint", "tint"),
                ("saturation", "saturation"),
                ("highlights", "highlights"),
                ("shadows", "shadows"),
                ("whites", "whites"),
                ("blacks", "blacks"),
                ("vibrance", "vibrance"),
                ("sharpen", "sharpen"),
                ("vignette", "vignette_amount"),
            ] {
                if let Some(val) = p.get(json_k).and_then(Value::as_f64)
                    && let Some(prm) = eff.param_mut(param_k)
                {
                    prm.value = ParamValue::Float(val);
                }
            }
            if let Some(look_idx) = u64_p(p, "look")
                && let Some(prm) = eff.param_mut("look")
            {
                prm.value = ParamValue::Choice(look_idx.min(8) as u32);
            }
        }
        Ok(())
    })?;
    Ok(json!({"clip": clip.0, "updated": true}))
}

fn audio_set_mix(s: &mut Session, p: &Value) -> Result<Value> {
    // The named clip, else the selected one.
    let ensured = ensure_editable_clip(s);
    let clip = target_clip(s, p).ok().or_else(|| ensured.map(ClipId)).ok_or_else(|| bad("kalantra.audio.setMix", "select a clip first"))?;
    let mut applied = Vec::new();
    for (flag, eff_id) in [
        ("eq", "parametric_eq"),
        ("compressor", "dynamics"),
        ("limiter", "hard_limiter"),
        ("denoise", "adaptive_noise_reduction"),
        ("reverb", "studio_reverb"),
    ] {
        if bool_p(p, flag) == Some(true) && s.execute("effects.apply", json!({"clips": [clip.0], "effect": eff_id})).is_ok() {
            applied.push(eff_id);
        }
    }
    if let Some(gain) = p.get("gainDb").and_then(Value::as_f64)
        && let Ok(clip) = target_clip(s, p)
    {
        let _ = s.execute("clip.audioGain", json!({"clips": [clip.0], "mode": "set", "db": gain}));
    } else if bool_p(p, "unmute") == Some(true)
        && let Ok(clip) = target_clip(s, p)
    {
        let _ = s.execute("clip.audioGain", json!({"clips": [clip.0], "mode": "set", "db": 0.0}));
    }
    Ok(json!({"applied": applied}))
}

fn clip_trim(s: &mut Session, p: &Value) -> Result<Value> {
    let ensured = ensure_editable_clip(s);
    let clip = target_clip(s, p).ok().or_else(|| ensured.map(ClipId)).ok_or_else(|| bad("kalantra.clip.trim", "select a clip first"))?;
    let seq = s.active_sequence().ok_or(EngineError::NoSequence)?;
    let (_, item) = seq.find_item(clip).ok_or_else(|| bad("kalantra.clip.trim", "clip not found"))?;
    let rate = seq.settings.frame_rate;
    let edge = str_p(p, "edge").unwrap_or("out");
    let mode = if bool_p(p, "ripple").unwrap_or(false) { "ripple" } else { "regular" };
    let delta_ticks = if bool_p(p, "toPlayhead").unwrap_or(false) {
        let ph = rate.snap_nearest(s.playhead());
        if edge == "in" { ph.0 - item.start.0 } else { ph.0 - item.end().0 }
    } else if let Some(target_sec) = p.get("targetDurationSeconds").and_then(Value::as_f64) {
        let target = rate.snap_nearest(Tick::from_seconds_f64(target_sec.max(0.1)));
        target.0 - item.duration.0
    } else if let Some(trim_sec) = p.get("trimSeconds").and_then(Value::as_f64) {
        let t = rate.snap_nearest(Tick::from_seconds_f64(trim_sec.abs())).0;
        if edge == "in" { t } else { -t }
    } else {
        let sec = p.get("deltaSeconds").and_then(Value::as_f64).unwrap_or(0.0);
        rate.snap_nearest(Tick::from_seconds_f64(sec)).0
    };
    s.execute("timeline.trim", json!({"clip": clip.0, "edge": edge, "mode": mode, "delta": delta_ticks}))
}

fn clip_move(s: &mut Session, p: &Value) -> Result<Value> {
    let ensured = ensure_editable_clip(s);
    let clip = target_clip(s, p).ok().or_else(|| ensured.map(ClipId)).ok_or_else(|| bad("kalantra.clip.move", "select a clip first"))?;
    let seq = s.active_sequence().ok_or(EngineError::NoSequence)?;
    let (track_id, item) = seq.find_item(clip).ok_or_else(|| bad("kalantra.clip.move", "clip not found"))?;
    let track_val: Value = match str_p(p, "track") {
        Some(t) => json!(t),
        None => json!(track_id.0),
    };
    let target_ticks = if let Some(sec) = p.get("timeSeconds").and_then(Value::as_f64) {
        Tick::from_seconds_f64(sec.max(0.0)).0
    } else if let Some(delta) = p.get("deltaSeconds").and_then(Value::as_f64) {
        (item.start.0 + Tick::from_seconds_f64(delta).0).max(0)
    } else {
        s.playhead().0
    };
    let insert = bool_p(p, "insert").unwrap_or(false);
    s.execute("timeline.move", json!({"moves": [{"clip": clip.0, "track": track_val, "time": target_ticks}], "insert": insert}))
}

fn timeline_cut_range(s: &mut Session, p: &Value) -> Result<Value> {
    let a = p.get("startSeconds").and_then(Value::as_f64).ok_or_else(|| bad("kalantra.timeline.cutRange", "`startSeconds` is required"))?.max(0.0);
    let b = p.get("endSeconds").and_then(Value::as_f64).ok_or_else(|| bad("kalantra.timeline.cutRange", "`endSeconds` is required"))?;
    if b <= a {
        return Err(bad("kalantra.timeline.cutRange", "`endSeconds` must be greater than `startSeconds`"));
    }
    let ripple = bool_p(p, "ripple").unwrap_or(true);
    let rate = s.sequence_rate();
    let in_ticks = rate.snap_nearest(Tick::from_seconds_f64(a));
    let out_ticks = (rate.snap_nearest(Tick::from_seconds_f64(b)) - rate.frame_duration()).max(in_ticks);
    s.execute("markers.markIn", json!({"time": in_ticks.0, "target": "program"}))?;
    s.execute("markers.markOut", json!({"time": out_ticks.0, "target": "program"}))?;
    let res = s.execute(if ripple { "sequence.extract" } else { "sequence.lift" }, json!({}))?;
    let _ = s.execute("markers.clearInOut", json!({"target": "program"}));
    Ok(res)
}

fn timeline_add_media(s: &mut Session, p: &Value) -> Result<Value> {
    ensure_seq(s);
    let query_lower = str_p(p, "query").map(|q| q.to_ascii_lowercase());
    let req_duration = p.get("durationSeconds").and_then(Value::as_f64).filter(|d| d.is_finite() && *d > 0.05).unwrap_or(5.0).clamp(0.1, 3600.0);
    let wants_blank = query_lower.as_deref().is_some_and(|q| q.contains("blank") || q.contains("black") || q.contains("empty") || q.contains("spacer"));
    let wants_matte = query_lower.as_deref().is_some_and(|q| q.contains("matte") || q.contains("color"));

    let explicit_non_seq = u64_p(p, "item").and_then(|id| {
        let item_id = ItemId(id);
        let it = s.project.item(item_id)?;
        (!matches!(it.kind, ItemKind::Sequence(_))).then_some(item_id)
    });

    let found_existing = if wants_blank || wants_matte {
        None
    } else {
        explicit_non_seq
            .or_else(|| {
                query_lower.as_deref().and_then(|q| {
                    s.project
                        .items
                        .iter()
                        .find_map(|(id, it)| (!matches!(it.kind, ItemKind::Sequence(_)) && it.name.to_ascii_lowercase().contains(q)).then_some(*id))
                })
            })
            .or_else(|| s.project.items.iter().find_map(|(id, it)| matches!(it.kind, ItemKind::Media(_)).then_some(*id)))
    };

    let item_id = if let Some(id) = found_existing {
        id
    } else {
        let cmd_id = if wants_matte { "file.newColorMatte" } else { "file.newBlackVideo" };
        let res = s.execute(cmd_id, json!({"seconds": req_duration}))?;
        let new_id = res.get("item").and_then(Value::as_u64).ok_or_else(|| bad("kalantra.timeline.addMedia", "failed to create blank media item"))?;
        ItemId(new_id)
    };

    let (has_video, has_audio) = s.project.source_streams(item_id);
    let requested_track = str_p(p, "track");
    let track = match requested_track {
        Some(t) => t,
        None if !has_video && has_audio => "A1",
        None => "V1",
    };

    let time_ticks = if let Some(sec) = p.get("timeSeconds").and_then(Value::as_f64) {
        Tick::from_seconds_f64(sec.max(0.0)).0
    } else {
        let ph = s.playhead();
        let occupied = s.active_sequence().is_some_and(|seq| {
            let tracks = if track.starts_with('A') || track.starts_with('a') { &seq.audio_tracks } else { &seq.video_tracks };
            tracks
                .iter()
                .find(|t| t.name.eq_ignore_ascii_case(track))
                .or_else(|| tracks.first())
                .is_some_and(|t| t.items.iter().any(|c| c.range().contains(ph)))
        });
        if occupied && !bool_p(p, "insert").unwrap_or(false) {
            s.active_sequence()
                .and_then(|seq| {
                    let tracks = if track.starts_with('A') || track.starts_with('a') { &seq.audio_tracks } else { &seq.video_tracks };
                    tracks
                        .iter()
                        .find(|t| t.name.eq_ignore_ascii_case(track))
                        .or_else(|| tracks.first())
                        .and_then(|t| t.items.iter().map(|c| c.range().end().0).max())
                })
                .unwrap_or(ph.0)
        } else {
            ph.0
        }
    };
    let insert = bool_p(p, "insert").unwrap_or(false);
    s.execute("timeline.place", json!({"item": item_id.0, "track": track, "time": time_ticks, "insert": insert}))
}

fn clip_transform(s: &mut Session, p: &Value) -> Result<Value> {
    let ensured = ensure_editable_clip(s);
    let clip = target_clip(s, p).ok().or_else(|| ensured.map(ClipId)).ok_or_else(|| bad("kalantra.clip.transform", "select a clip first"))?;
    let seq_id = s.state.active_sequence.ok_or(EngineError::NoSequence)?;
    s.edit("Transform Clip", |proj, _| {
        let Some(seq) = proj.sequence_mut(seq_id) else {
            return Err(EngineError::NoSequence);
        };
        let Some((_, item)) = seq.find_item_mut(clip) else {
            return Err(bad("kalantra.clip.transform", "clip not found"));
        };
        if let Some(eff) = item.effects.iter_mut().find(|e| e.effect == "motion") {
            if let Some(sc) = p.get("scale").and_then(Value::as_f64)
                && let Some(prm) = eff.param_mut("scale")
            {
                prm.value = ParamValue::Float(sc.clamp(1.0, 1000.0));
            }
            if let Some(rot) = p.get("rotation").and_then(Value::as_f64)
                && let Some(prm) = eff.param_mut("rotation")
            {
                prm.value = ParamValue::Float(rot);
            }
        }
        if let Some(op) = p.get("opacity").and_then(Value::as_f64)
            && let Some(eff) = item.effects.iter_mut().find(|e| e.effect == "opacity")
            && let Some(prm) = eff.param_mut("opacity")
        {
            prm.value = ParamValue::Float(op.clamp(0.0, 100.0));
        }
        Ok(())
    })?;
    if let Some(speed) = p.get("speed").and_then(Value::as_f64) {
        let _ = s.execute("clip.speedDuration", json!({"clips": [clip.0], "speed": speed.clamp(10.0, 1000.0)}));
    }
    Ok(json!({"clip": clip.0, "transformed": true}))
}

/// The backend project this one is linked to on Kalantra Studio at `backend` (F2): saved with the
/// project, so another computer opening the same file uses the same backend project.
fn studio_link(s: &mut Session, p: &Value) -> Result<Value> {
    let backend = str_p(p, "backend").ok_or_else(|| bad("kalantra.studio.link", "`backend` is required"))?;
    Ok(json!({"projectId": s.project.studio.studio_links.get(backend.trim_end_matches('/'))}))
}

fn studio_set_link(s: &mut Session, p: &Value) -> Result<Value> {
    const CMD: &str = "kalantra.studio.setLink";
    let backend = str_p(p, "backend").ok_or_else(|| bad(CMD, "`backend` is required"))?.trim_end_matches('/').to_string();
    let project = match p.get("projectId") {
        Some(Value::String(id)) if !id.trim().is_empty() => Some(id.trim().to_string()),
        Some(Value::Null) | None => None,
        _ => return Err(bad(CMD, "`projectId` must be a backend project id or null")),
    };
    if s.project.studio.studio_links.get(&backend) == project.as_ref() {
        return Ok(json!({"changed": false}));
    }
    s.edit("Link to Kalantra Studio", |proj, _| {
        match &project {
            Some(id) => proj.studio.studio_links.insert(backend.clone(), id.clone()),
            None => proj.studio.studio_links.remove(&backend),
        };
        Ok(())
    })?;
    Ok(json!({"changed": true}))
}

pub fn commands() -> Vec<CommandSpec> {
    vec![
        CommandSpec { id: "kalantra.studio.link", label: "Kalantra Studio Link", menu: &[], shortcut: None, params: r#"{"backend":str}"#, enabled: always, run: studio_link, journal: false, named: Default::default() },
        CommandSpec { id: "kalantra.studio.setLink", label: "Link to Kalantra Studio", menu: &[], shortcut: None, params: r#"{"backend":str,"projectId":str?}"#, enabled: always, run: studio_set_link, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.ui.navigate", label: "Navigate Studio UI", menu: &[], shortcut: None, params: r#"{"page":str?,"tab":str?,"action":str?}"#, enabled: always, run: ui_navigate, journal: false, named: Default::default() },
        CommandSpec { id: "kalantra.color.setParams", label: "Set Color Grading Parameters", menu: &[], shortcut: None, params: r#"{"clip":id?,"exposure":f64?,"contrast":f64?,"temperature":f64?,"tint":f64?,"saturation":f64?,"highlights":f64?,"shadows":f64?,"whites":f64?,"blacks":f64?,"vibrance":f64?,"sharpen":f64?,"vignette":f64?,"look":u32?}"#, enabled: always, run: color_set_params, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.audio.setMix", label: "Set Audio Mix & DSP", menu: &[], shortcut: None, params: r#"{"eq":bool?,"compressor":bool?,"limiter":bool?,"denoise":bool?,"reverb":bool?,"gainDb":f64?}"#, enabled: always, run: audio_set_mix, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.clip.transform", label: "Transform Clip Motion", menu: &[], shortcut: None, params: r#"{"clip":id?,"scale":f64?,"rotation":f64?,"opacity":f64?,"speed":f64?}"#, enabled: always, run: clip_transform, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.clip.crop", label: "Crop Clip", menu: &[], shortcut: None, params: r#"{"clip":id?,"left":f64?,"top":f64?,"right":f64?,"bottom":f64?,"feather":f64?,"zoom":bool?}"#, enabled: always, run: clip_crop, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.clip.trim", label: "Trim Clip", menu: &[], shortcut: None, params: r#"{"clip":id?,"edge":"in|out"?,"trimSeconds":f64?,"deltaSeconds":f64?,"targetDurationSeconds":f64?,"toPlayhead":bool?,"ripple":bool?}"#, enabled: has_seq, run: clip_trim, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.clip.move", label: "Move Clip", menu: &[], shortcut: None, params: r#"{"clip":id?,"timeSeconds":f64?,"deltaSeconds":f64?,"track":str?,"insert":bool?}"#, enabled: has_seq, run: clip_move, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.timeline.cutRange", label: "Cut Time Range", menu: &[], shortcut: None, params: r#"{"startSeconds":f64,"endSeconds":f64,"ripple":bool?}"#, enabled: has_seq, run: timeline_cut_range, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.timeline.addMedia", label: "Add Media to Timeline", menu: &[], shortcut: None, params: r#"{"item":id?,"query":str?,"durationSeconds":f64?,"timeSeconds":f64?,"track":str?,"insert":bool?}"#, enabled: has_seq, run: timeline_add_media, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.applyChromaKey", label: "Apply Green Screen Chroma Key", menu: &[], shortcut: None, params: r#"{"clip":id?,"color":[f32;4]?,"tolerance":f64?,"soften":f64?,"choke":f64?,"transparency":f64?,"highlight":f64?,"shadow":f64?,"output":u32?}"#, enabled: always, run: vfx_apply_chroma_key, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.snapshot.create", label: "Create Snapshot", menu: &[], shortcut: None, params: r#"{"label":str?,"branch":str?,"notes":str?}"#, enabled: always, run: snapshot_create, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.snapshot.restore", label: "Restore Snapshot", menu: &[], shortcut: None, params: r#"{"id":u64}"#, enabled: always, run: snapshot_restore, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.snapshot.compare", label: "Compare Snapshots", menu: &[], shortcut: None, params: r#"{"a":u64,"b":u64?}"#, enabled: always, run: snapshot_compare, journal: false, named: Default::default() },
        CommandSpec { id: "kalantra.project.configure", label: "Configure Project", menu: &[], shortcut: None, params: r#"{"name":str?,"width":u32?,"height":u32?,"fps":f64?,"sampleRate":u32?,"template":str?}"#, enabled: always, run: project_configure, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.project.setMetadata", label: "Set Project Metadata", menu: &[], shortcut: None, params: r#"{"director":str?,"client":str?,"productionCode":str?,"reelPrefix":str?,"namingPattern":str?}"#, enabled: always, run: project_set_metadata, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.project.verify", label: "Verify Project Health", menu: &[], shortcut: None, params: "{}", enabled: always, run: project_verify, journal: false, named: Default::default() },
        CommandSpec { id: "kalantra.media.tag", label: "Tag Media Item", menu: &[], shortcut: None, params: r#"{"item":id,"tag":str,"remove":bool?}"#, enabled: always, run: media_tag, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.media.setMeta", label: "Set Production Media Metadata", menu: &[], shortcut: None, params: r#"{"item":id,"reel":str?,"roll":str?,"scene":str?,"take":str?,"slate":str?,"soundRoll":str?,"cameraLut":str?,"lens":str?,"debayer":str?}"#, enabled: always, run: media_set_meta, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.media.addWatchFolder", label: "Add Watch Folder", menu: &[], shortcut: None, params: r#"{"folder":str}"#, enabled: always, run: media_add_watch_folder, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.review.comment", label: "Add Review Comment", menu: &[], shortcut: None, params: r#"{"text":str,"author":str?,"category":str?,"time":i64?,"end":i64?,"shape":str?}"#, enabled: always, run: review_comment, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.review.reply", label: "Reply Review Comment", menu: &[], shortcut: None, params: r#"{"id":u64,"text":str,"author":str?}"#, enabled: always, run: review_reply, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.review.resolve", label: "Resolve Review Comment", menu: &[], shortcut: None, params: r#"{"id":u64,"resolved":bool?}"#, enabled: always, run: review_resolve, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.review.toTask", label: "Convert Comment to Task", menu: &[], shortcut: None, params: r#"{"id":u64}"#, enabled: has_seq, run: review_to_task, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.review.approve", label: "Update Review Approval", menu: &[], shortcut: None, params: r#"{"stage":str,"status":str,"reviewer":str?,"notes":str?}"#, enabled: always, run: review_approve, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.review.setRole", label: "Set Collaborator Role", menu: &[], shortcut: None, params: r#"{"name":str,"role":str?,"canDownload":bool?,"restricted":bool?,"expires":str?}"#, enabled: always, run: review_set_role, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.effects.saveMacro", label: "Save Effect Macro", menu: &[], shortcut: None, params: r#"{"name":str,"category":str?,"clip":id?}"#, enabled: has_seq, run: effects_save_macro, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.color.saveLook", label: "Save Color Look", menu: &[], shortcut: None, params: r#"{"name":str,"exposure":f64?,"contrast":f64?,"temperature":f64?,"tint":f64?,"saturation":f64?}"#, enabled: always, run: color_save_look, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.color.applyLook", label: "Apply Color Look", menu: &[], shortcut: None, params: r#"{"id":u64,"clip":id?}"#, enabled: has_seq, run: color_apply_look, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.init", label: "Initialize VFX Graph", menu: &[], shortcut: None, params: r#"{"clip":id?}"#, enabled: has_seq, run: vfx_init, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.addNode", label: "Add VFX Node", menu: &[], shortcut: None, params: r#"{"clip":id?,"kind":str}"#, enabled: has_seq, run: vfx_add_node, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.removeNode", label: "Remove VFX Node", menu: &[], shortcut: None, params: r#"{"clip":id?,"node":u64}"#, enabled: has_seq, run: vfx_remove_node, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.toggleNode", label: "Toggle VFX Node", menu: &[], shortcut: None, params: r#"{"clip":id?,"node":u64,"enabled":bool?}"#, enabled: has_seq, run: vfx_toggle_node, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.setParam", label: "Set VFX Node Parameter", menu: &[], shortcut: None, params: r#"{"clip":id?,"node":u64,"param":str,"value":f64}"#, enabled: has_seq, run: vfx_set_param, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.connect", label: "Connect VFX Nodes", menu: &[], shortcut: None, params: r#"{"clip":id?,"from":u64,"to":u64}"#, enabled: has_seq, run: vfx_connect, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.disconnect", label: "Disconnect VFX Nodes", menu: &[], shortcut: None, params: r#"{"clip":id?,"from":u64,"to":u64}"#, enabled: has_seq, run: vfx_disconnect, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.setAov", label: "Select EXR AOV Layer", menu: &[], shortcut: None, params: r#"{"clip":id?,"aov":str}"#, enabled: has_seq, run: vfx_set_aov, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.trackPoint", label: "Add VFX Tracker Point", menu: &[], shortcut: None, params: r#"{"clip":id?,"name":str?,"x":f64?,"y":f64?}"#, enabled: has_seq, run: vfx_track_point, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.routeViewer", label: "Route VFX Node to Viewer 1/2", menu: &[], shortcut: None, params: r#"{"clip":id?,"slot":1|2,"node":u64?}"#, enabled: has_seq, run: vfx_route_viewer, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.setSpline", label: "Set VFX Spline Easing Curve", menu: &[], shortcut: None, params: r#"{"clip":id?,"mode":str?,"handles":[f32;4]?}"#, enabled: has_seq, run: vfx_set_spline, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.add3dObject", label: "Add 3D Scene Object", menu: &[], shortcut: None, params: r#"{"clip":id?,"kind":str,"name":str?}"#, enabled: has_seq, run: vfx_add_3d_object, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.update3dObject", label: "Update 3D Scene Object", menu: &[], shortcut: None, params: r#"{"clip":id?,"id":u64,"name":str?,"pos":[f32;3]?,"rot":[f32;3]?,"scale":[f32;3]?,"color":[f32;3]?,"intensity":f32?,"visible":bool?}"#, enabled: has_seq, run: vfx_update_3d_object, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.remove3dObject", label: "Remove 3D Scene Object", menu: &[], shortcut: None, params: r#"{"clip":id?,"id":u64}"#, enabled: has_seq, run: vfx_remove_3d_object, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.vfx.exportSceneBundle", label: "Export Clean-Room VFX Round-Trip Bundle", menu: &[], shortcut: None, params: r#"{"clip":id?,"app":"compositor|scene3d"?,"shotName":str?}"#, enabled: has_seq, run: vfx_export_scene_bundle, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.script.addBlock", label: "Add Script Block", menu: &[], shortcut: None, params: r#"{"kind":str?,"text":str?,"sceneTag":str?,"seconds":f64?}"#, enabled: always, run: script_add_block, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.script.autoBreakdown", label: "Auto-Breakdown Script", menu: &[], shortcut: None, params: "{}", enabled: always, run: script_auto_breakdown, journal: false, named: Default::default() },
        CommandSpec { id: "kalantra.storyboard.addPanel", label: "Add Storyboard Panel", menu: &[], shortcut: None, params: r#"{"title":str?,"scene":str?,"shot":str?,"angle":str?,"size":str?,"duration":f64?,"notes":str?,"item":id?}"#, enabled: always, run: storyboard_add, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.storyboard.generateFromScript", label: "Generate Storyboard from Script", menu: &[], shortcut: None, params: "{}", enabled: always, run: storyboard_from_script, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.storyboard.approve", label: "Approve Storyboard Panel", menu: &[], shortcut: None, params: r#"{"id":u64}"#, enabled: always, run: storyboard_approve, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.gen.generate", label: "Generate AI Media", menu: &[], shortcut: None, params: r#"{"modality":str,"operation":str?,"prompt":str,"provider":str?,"model":str?,"aspect":str?,"duration":f64?,"insert":bool?,"lang":str?,"emotion":str?,"bpm":f64?}"#, enabled: always, run: gen_generate, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.gen.addStyleProfile", label: "Add Style Profile", menu: &[], shortcut: None, params: r#"{"name":str,"kind":str?,"notes":str?,"weight":f64?}"#, enabled: always, run: gen_add_style, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.gen.toggleStyleLock", label: "Toggle Style Profile Lock", menu: &[], shortcut: None, params: r#"{"id":u64,"locked":bool?,"weight":f64?}"#, enabled: always, run: gen_toggle_style_lock, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.gen.savePromptTemplate", label: "Save Prompt Template", menu: &[], shortcut: None, params: r#"{"name":str,"prompt":str,"modality":str?,"weight":f64?}"#, enabled: always, run: gen_save_prompt_template, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.gen.governJob", label: "Update Generative Job Governance", menu: &[], shortcut: None, params: r#"{"id":u64,"rights":str?,"disclosed":bool?}"#, enabled: always, run: gen_govern_job, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.gen.timelineAction", label: "Generative Timeline Action", menu: &[], shortcut: None, params: r#"{"id":u64,"action":str?}"#, enabled: has_seq, run: gen_timeline_action, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.qc.run", label: "Run Technical QC", menu: &[], shortcut: None, params: "{}", enabled: always, run: qc_run, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.export.queueJob", label: "Queue Delivery Job", menu: &[], shortcut: None, params: r#"{"preset":str?,"aspect":str?,"watermarked":bool?}"#, enabled: has_seq, run: export_queue_job, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.export.buildVersions", label: "Build Multi-Aspect Versions", menu: &[], shortcut: None, params: "{}", enabled: has_seq, run: export_build_versions, journal: true, named: Default::default() },
        CommandSpec { id: "kalantra.settings.updatePolicy", label: "Update AI & Security Policy", menu: &[], shortcut: None, params: r#"{"localOnlyAi":bool?,"localOnlyProject":bool?,"cloudConsent":bool?,"trainingOptOut":bool?,"faceConsent":bool?,"voiceConsent":bool?,"c2paDefault":bool?,"dryRunDefault":bool?,"stepByStep":bool?,"crossMemory":bool?,"encryptedPackage":bool?,"monthlyBudget":f64?,"autopilotSpend":f64?}"#, enabled: always, run: settings_update_policy, journal: true, named: Default::default() },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn demo_session() -> Session {
        let mut s = Session::default();
        s.execute("file.openDemoProject", json!({"force": true})).unwrap();
        s
    }

    #[test]
    fn snapshots_capture_and_restore_project_state() {
        let mut s = demo_session();
        let original_name = s.project.name.clone();
        let snap = s.execute("kalantra.snapshot.create", json!({"label": "V1 Cut", "branch": "main"})).unwrap();
        let snap_id = snap["id"].as_u64().unwrap();
        s.execute("kalantra.project.configure", json!({"name": "Modified Cut"})).unwrap();
        assert_eq!(s.project.name, "Modified Cut");
        s.execute("kalantra.snapshot.restore", json!({"id": snap_id})).unwrap();
        assert_eq!(s.project.name, original_name);
    }

    #[test]
    fn review_comments_reply_resolve_task_and_approval_work() {
        let mut s = demo_session();
        let before_markers = s.active_sequence().unwrap().markers.len();
        let c = s.execute("kalantra.review.comment", json!({"text": "Tighten cut", "author": "Director", "shape": "arrow"})).unwrap();
        let cid = c["id"].as_u64().unwrap();
        s.execute("kalantra.review.reply", json!({"id": cid, "text": "Done"})).unwrap();
        s.execute("kalantra.review.resolve", json!({"id": cid, "resolved": true})).unwrap();
        s.execute("kalantra.review.toTask", json!({"id": cid})).unwrap();
        s.execute("kalantra.review.approve", json!({"stage": "Rough Cut", "status": "Approved"})).unwrap();
        assert_eq!(s.active_sequence().unwrap().markers.len(), before_markers + 1);
        assert!(s.project.studio.review_comments[0].resolved);
        assert_eq!(s.project.studio.review_approvals[0].status, "Approved");
    }

    #[test]
    fn vfx_node_graph_syncs_live_effects_to_clip() {
        let mut s = demo_session();
        let clip_id = s.active_sequence().unwrap().video_tracks[0].items[0].id;
        s.execute("kalantra.vfx.init", json!({"clip": clip_id.0})).unwrap();
        let added = s.execute("kalantra.vfx.addNode", json!({"clip": clip_id.0, "kind": "GaussianBlur"})).unwrap();
        let node_id = added["node"].as_u64().unwrap();
        s.execute("kalantra.vfx.setParam", json!({"clip": clip_id.0, "node": node_id, "param": "blurriness", "value": 24.0})).unwrap();
        let clip = s.active_sequence().unwrap().find_item(clip_id).unwrap().1;
        let blur = clip.effects.iter().find(|e| e.effect == "gaussian_blur").expect("blur synced");
        assert_eq!(blur.param("blurriness").unwrap().value, ParamValue::Float(24.0));
    }

    #[test]
    fn generative_media_creates_and_reuses_an_asset() {
        let mut s = demo_session();
        let before_items = s.project.items.len();
        let res = s.execute("kalantra.gen.generate", json!({"modality": "Image", "prompt": "Ocean sunset", "insert": false})).unwrap();
        let item_id = res["item"].as_u64().expect("created item");
        assert_eq!(s.project.items.len(), before_items + 1);
        let rec = s
            .execute(
                "kalantra.gen.generate",
                json!({"modality": "Image", "prompt": "Ocean sunset", "existingItem": item_id, "insert": false}),
            )
            .unwrap();
        assert_eq!(rec["item"].as_u64(), Some(item_id));
        assert_eq!(s.project.items.len(), before_items + 1);

    }

    #[test]
    fn generative_stems_budget_and_local_only_governance_work() {
        let mut s = demo_session();
        let stems = s.execute("kalantra.gen.generate", json!({"modality": "Music", "operation": "StemSplit", "prompt": "Cinematic brass pulse", "insert": false})).unwrap();
        assert_eq!(stems["stems"].as_array().unwrap().len(), 4);

        s.execute("kalantra.settings.updatePolicy", json!({"localOnlyAi": true, "monthlyBudget": 1.0})).unwrap();
        let blocked = s.execute("kalantra.gen.generate", json!({"modality": "Image", "prompt": "Desert", "provider": "Connected Cloud API", "insert": false}));
        assert!(blocked.is_err());

        s.execute("kalantra.gen.savePromptTemplate", json!({"name": "Hero Look", "prompt": "Golden hour cinema", "modality": "Image"})).unwrap();
        let v2 = s.execute("kalantra.gen.savePromptTemplate", json!({"name": "Hero Look", "prompt": "Golden hour 35mm", "modality": "Image"})).unwrap();
        assert_eq!(v2["version"], json!(2));
    }

    #[test]
    fn vfx_cycle_detection_and_disconnect_work() {
        let mut s = demo_session();
        let clip_id = s.active_sequence().unwrap().video_tracks[0].items[0].id;
        s.execute("kalantra.vfx.init", json!({"clip": clip_id.0})).unwrap();
        assert!(s.execute("kalantra.vfx.connect", json!({"clip": clip_id.0, "from": 4, "to": 1})).is_err());
        s.execute("kalantra.vfx.disconnect", json!({"clip": clip_id.0, "from": 2, "to": 3})).unwrap();
        s.execute("kalantra.vfx.connect", json!({"clip": clip_id.0, "from": 2, "to": 3})).unwrap();
    }

    #[test]
    fn storyboard_generates_from_script() {
        let mut s = demo_session();
        s.execute("kalantra.script.addBlock", json!({"kind": "SceneHeading", "text": "EXT. ROOFTOP - NIGHT", "sceneTag": "SC-01"})).unwrap();
        let sb = s.execute("kalantra.storyboard.generateFromScript", json!({})).unwrap();
        assert_eq!(sb["created"], json!(1));
    }

    #[test]
    fn audio_mix_and_export_versions_work() {
        let mut s = demo_session();
        let audio_clip = s.active_sequence().unwrap().audio_tracks.first().and_then(|t| t.items.first()).map(|i| i.id);
        if let Some(ac) = audio_clip {
            s.execute("kalantra.audio.setMix", json!({"clip": ac.0, "gainDb": -6.0})).unwrap();
            let updated_gain = s.active_sequence().unwrap().find_item(ac).unwrap().1.gain_db;
            assert!((updated_gain - (-6.0)).abs() < 0.01, "expected -6.0 dB, got {updated_gain}");
        }

        let master = s.state.active_sequence.unwrap();
        let clips = |s: &Session, id: ItemId| s.project.sequence(id).unwrap().video_tracks.iter().map(|t| t.items.len()).sum::<usize>();
        let master_clips = clips(&s, master);
        let pack = s.execute("kalantra.export.buildVersions", json!({})).unwrap();
        let versions = pack["versions"].as_array().unwrap();
        assert_eq!(versions.len(), 4);
        // Each version is a copy of the master (same clips) at its own frame size, and listed as not exported.
        for v in versions {
            let id = ItemId(v["sequence"].as_u64().unwrap());
            assert_eq!(clips(&s, id), master_clips, "{v}");
            let settings = &s.project.sequence(id).unwrap().settings;
            assert_eq!((settings.width, settings.height), (v["width"].as_u64().unwrap() as u32, v["height"].as_u64().unwrap() as u32));
        }
        assert!(s.project.studio.export_queue.iter().all(|q| q.status == "Not exported yet" && q.checksum.is_empty()));
        // One undo step takes all four away.
        s.execute("edit.undo", json!({})).unwrap();
        assert!(versions.iter().all(|v| s.project.item(ItemId(v["sequence"].as_u64().unwrap())).is_none()));
    }

    #[test]
    fn studio_commands_change_only_the_clip_the_user_chose() {
        let mut s = demo_session();
        s.state.selection.clear();
        let before = s.project.clone();
        for cmd in ["kalantra.clip.crop", "kalantra.vfx.applyChromaKey", "kalantra.color.setParams", "kalantra.clip.transform", "kalantra.audio.setMix"] {
            let err = s.execute(cmd, json!({})).unwrap_err().to_string();
            assert!(err.contains("select a clip first"), "{cmd}: {err}");
        }
        assert_eq!(serde_json::to_value(&s.project).unwrap(), serde_json::to_value(&before).unwrap(), "nothing changed");
        // With a clip chosen, it is that clip that changes.
        let clip = s.active_sequence().unwrap().video_tracks[0].items.last().unwrap().id;
        s.state.selection = vec![clip];
        s.execute("kalantra.clip.crop", json!({"left": 10.0})).unwrap();
        let cropped = s.active_sequence().unwrap().find_item(clip).unwrap().1;
        assert!(cropped.effects.iter().any(|e| e.effect == "crop"), "{:?}", cropped.effects.iter().map(|e| &e.effect).collect::<Vec<_>>());
    }

    #[test]
    fn qc_and_range_cut_need_an_open_sequence_and_make_none() {
        let mut s = Session::default();
        let items = s.project.items.len();
        assert!(s.execute("kalantra.qc.run", json!({})).is_err());
        assert!(s.execute("kalantra.timeline.cutRange", json!({"startSeconds": 0.0, "endSeconds": 1.0})).is_err());
        assert_eq!(s.project.items.len(), items, "no sequence was made");
    }

    #[test]
    fn the_studio_link_is_saved_with_the_project_per_backend() {
        let mut s = demo_session();
        let at = |s: &mut Session, backend: &str| s.execute("kalantra.studio.link", json!({"backend": backend})).unwrap()["projectId"].clone();
        assert_eq!(at(&mut s, "https://studio.example"), Value::Null);
        s.execute("kalantra.studio.setLink", json!({"backend": "https://studio.example/", "projectId": "p1"})).unwrap();
        assert_eq!(at(&mut s, "https://studio.example"), json!("p1"));
        assert_eq!(at(&mut s, "http://127.0.0.1:8788"), Value::Null, "another backend has its own link");
        // It goes into the project file and comes back.
        let saved = serde_json::to_value(&s.project).unwrap();
        let reopened: kalantra_project::Project = serde_json::from_value(saved).unwrap();
        assert_eq!(reopened.studio.studio_links.get("https://studio.example").map(String::as_str), Some("p1"));
        // Same link again: no new undo step.
        assert_eq!(s.execute("kalantra.studio.setLink", json!({"backend": "https://studio.example", "projectId": "p1"})).unwrap()["changed"], json!(false));
        s.execute("kalantra.studio.setLink", json!({"backend": "https://studio.example", "projectId": null})).unwrap();
        assert_eq!(at(&mut s, "https://studio.example"), Value::Null);
    }

    #[test]
    fn caption_translation_and_name_checksums_are_gone() {
        let mut s = demo_session();
        assert!(s.execute("kalantra.captions.translate", json!({"lang": "es"})).is_err());
        assert!(s.execute("kalantra.media.verifyChecksum", json!({"item": 1})).is_err());
    }

    #[test]
    fn add_media_rejects_sequence_id_creates_blank_and_undo_undoes_edit() {
        let mut s = Session::default();
        s.execute("file.newSequence", json!({"name": "Sequence 01"})).unwrap();
        let seq_id = s.state.active_sequence.unwrap().0;

        // Passing the sequence's own ID must not fail with nested-sequence error.
        s.execute("kalantra.timeline.addMedia", json!({"item": seq_id, "query": "blank", "durationSeconds": 10.0})).unwrap();
        let count_after_add = s.active_sequence().unwrap().video_tracks[0].items.len();
        assert_eq!(count_after_add, 1);

        // A single Undo must undo the timeline edit.
        s.execute("edit.undo", json!({})).unwrap();
        assert_eq!(s.active_sequence().unwrap().video_tracks[0].items.len(), 0);
        s.execute("edit.redo", json!({})).unwrap();
        assert_eq!(s.active_sequence().unwrap().video_tracks[0].items.len(), 1);
    }

    #[test]
    fn vfx_3d_scene_dual_viewer_spline_and_roundtrip_bundle_work() {
        let mut s = demo_session();
        let clip_id = s.active_sequence().unwrap().video_tracks[0].items[0].id;
        s.execute("kalantra.vfx.init", json!({"clip": clip_id.0})).unwrap();

        // Dual viewer routing (1 / 2)
        s.execute("kalantra.vfx.routeViewer", json!({"clip": clip_id.0, "slot": 1, "node": 2})).unwrap();
        s.execute("kalantra.vfx.routeViewer", json!({"clip": clip_id.0, "slot": 2, "node": 3})).unwrap();
        let g = s.project.studio.node_graphs.get(&clip_id).unwrap();
        assert_eq!(g.viewer_left_node, Some(2));
        assert_eq!(g.viewer_right_node, Some(3));

        // Spline easing curve
        s.execute("kalantra.vfx.setSpline", json!({"clip": clip_id.0, "mode": "Spring", "handles": [0.2, 0.9, 0.3, 1.2]})).unwrap();
        assert_eq!(s.project.studio.node_graphs.get(&clip_id).unwrap().spline_mode, "Spring");

        // 3D Scene CRUD + OBJ/manifest round-trip export
        let added = s.execute("kalantra.vfx.add3dObject", json!({"clip": clip_id.0, "kind": "Sphere", "name": "MoonSphere"})).unwrap();
        let oid = added["id"].as_u64().unwrap();
        s.execute("kalantra.vfx.update3dObject", json!({"clip": clip_id.0, "id": oid, "pos": [1.5, 2.0, -0.5], "visible": true})).unwrap();
        let bundle = s.execute("kalantra.vfx.exportSceneBundle", json!({"clip": clip_id.0, "app": "scene3d", "shotName": "HeroShot"})).unwrap();
        assert_eq!(bundle["manifest"]["licenseBoundary"], "external-process-open-format-only");
        assert!(bundle["obj"].as_str().unwrap().contains("o HeroProp"));
        assert_eq!(s.project.studio.node_graphs.get(&clip_id).unwrap().round_trips.len(), 1);

        s.execute("kalantra.vfx.remove3dObject", json!({"clip": clip_id.0, "id": oid})).unwrap();
        assert!(s.project.studio.node_graphs.get(&clip_id).unwrap().scene_3d.objects.iter().all(|o| o.id != oid));
    }
}
