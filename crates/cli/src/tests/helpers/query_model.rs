//! A slow model of tree queries, to compare the results of the query cursor with.
//!
//! It tries every way to match a pattern, straight from the documented meaning of each
//! construct, and shares nothing with the library's query compiler or cursor:
//!
//! - The parts of a sequence match in order. Other nodes are allowed between them, unless there is
//!   an anchor between them.
//! - Repetitions of a pattern directly follow each other.
//! - An anchor between two parts allows only anonymous nodes between them. After `_`, which matches
//!   anonymous nodes as well, it allows none. If the part next to the anchor matches no nodes, the
//!   anchor only applies if all of the separators up to the nearest part that does match are
//!   anchors. At the edge of a node's children, it applies to the first or last child that is
//!   matched, if there is one. If none is matched, and there are anchors at both edges and between
//!   all parts, then the node has no named children. At the start of the whole pattern, an anchor
//!   has no effect.
//! - A capture or field on a group applies to the first node that the group matches. On a
//!   repetition, it applies to every repetition. This includes a group that begins with a
//!   repetition.
//! - Predicates match no nodes, so a pattern means the same without them. The exception is a branch
//!   of an alternation with no nodes, which can match nothing.
//! - Of the matches with the same root, only those whose captures are not all in another match are
//!   reported, and only once.
use std::{collections::HashSet, fmt};

/// A part of a sequence, and whether there is an anchor in front of it.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Item {
    pub is_anchored: bool,
    pub pattern: Pattern,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct NodePattern {
    /// The node's type, or `None` for a wildcard.
    pub kind: Option<String>,
    pub is_named: bool,
    pub negated_fields: Vec<String>,
    pub children: Vec<Item>,
    pub has_end_anchor: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Quantifier {
    ZeroOrOne,
    ZeroOrMore,
    OneOrMore,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Pattern {
    Node(NodePattern),
    Group(Vec<Item>),
    Alternation(Vec<Self>),
    Quantified(Box<Self>, Quantifier),
    Captured(Box<Self>, String),
    Field(String, Box<Self>),
    Predicate,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TreeNode {
    /// The position of the node in a depth-first walk of the tree.
    pub id: usize,
    pub kind: String,
    pub is_named: bool,
    pub field: Option<String>,
    pub children: Vec<Self>,
}

/// The name of a capture, and the id of the node that it captured.
pub type Capture = (String, usize);

impl fmt::Display for Quantifier {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::ZeroOrOne => "?",
            Self::ZeroOrMore => "*",
            Self::OneOrMore => "+",
        })
    }
}

impl fmt::Display for Pattern {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Node(node) => write!(f, "{node}"),
            Self::Group(items) => write!(f, "({})", join(items)),
            Self::Alternation(branches) => write!(f, "[{}]", join(branches)),
            Self::Quantified(pattern, quantifier) => write!(f, "{pattern}{quantifier}"),
            Self::Captured(pattern, name) => write!(f, "{pattern} @{name}"),
            Self::Field(name, pattern) => write!(f, "{name}: {pattern}"),
            Self::Predicate => f.write_str("(#set! a b)"),
        }
    }
}

impl fmt::Display for Item {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let anchor = if self.is_anchored { ". " } else { "" };
        write!(f, "{anchor}{}", self.pattern)
    }
}

impl fmt::Display for NodePattern {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if !self.is_named {
            return match &self.kind {
                Some(kind) => write!(f, "{kind:?}"),
                None => f.write_str("_"),
            };
        }
        write!(f, "({}", self.kind.as_deref().unwrap_or("_"))?;
        for field in &self.negated_fields {
            write!(f, " !{field}")?;
        }
        for item in &self.children {
            write!(f, " {item}")?;
        }
        f.write_str(if self.has_end_anchor { " .)" } else { ")" })
    }
}

fn join(patterns: &[impl fmt::Display]) -> String {
    let texts = patterns.iter().map(ToString::to_string);
    texts.collect::<Vec<_>>().join(" ")
}

/// Which nodes are allowed between two matched siblings.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Gap {
    /// The pattern starts here, so there is nothing that an anchor could apply to.
    Start,
    AnyNodes,
    AnonymousNodes,
    Nothing,
}

/// One way to match a pattern with some of the children of a node.
#[derive(Clone, Default, PartialEq, Eq, Hash)]
struct Run {
    /// The positions of the first and last matched child, if there are any.
    span: Option<(usize, usize)>,
    ends_with_any_node: bool,
    /// The positions of the children that a capture or field on the pattern applies to.
    heads: Vec<usize>,
    captures: Vec<Capture>,
}

impl Run {
    /// Add a part that comes after this one. It does not change the heads.
    fn then(&self, next: &Self) -> Self {
        let mut result = self.clone();
        let Some((next_first, next_last)) = next.span else {
            return result;
        };
        let first = self.span.map_or(next_first, |(first, _)| first);
        result.span = Some((first, next_last));
        result.ends_with_any_node = next.ends_with_any_node;
        result.captures.extend_from_slice(&next.captures);
        result
    }
}

impl Pattern {
    /// Get the captures of each match in a tree. The order of the matches has no meaning.
    pub fn matches(&self, root: &TreeNode) -> Vec<Vec<Capture>> {
        let pattern = self.without_predicates().expect("pattern has no nodes");
        let mut result = Vec::new();
        pattern.add_matches(std::slice::from_ref(root), &mut result);
        result
    }

    fn add_matches(&self, siblings: &[TreeNode], result: &mut Vec<Vec<Capture>>) {
        let runs = self.runs(siblings, 0, Gap::Start);
        if self.is_rooted() {
            for position in 0..siblings.len() {
                let is_root = |run: &&Run| run.span == Some((position, position));
                result.extend(longest_matches(runs.iter().filter(is_root)));
            }
        } else {
            result.extend(longest_matches(
                runs.iter().filter(|run| run.span.is_some()),
            ));
        }
        for sibling in siblings {
            self.add_matches(&sibling.children, result);
        }
    }

    /// Whether the pattern always matches a single node and its descendants.
    pub fn is_rooted(&self) -> bool {
        match self {
            Self::Node(_) => true,
            Self::Group(items) => items.len() == 1 && items[0].pattern.is_rooted(),
            Self::Alternation(branches) => branches.iter().all(Self::is_rooted),
            Self::Captured(pattern, _) | Self::Field(_, pattern) => pattern.is_rooted(),
            Self::Quantified(..) | Self::Predicate => false,
        }
    }

    pub fn has_nodes(&self) -> bool {
        match self {
            Self::Node(_) => true,
            Self::Group(items) => items.iter().any(|item| item.pattern.has_nodes()),
            Self::Alternation(branches) => branches.iter().any(Self::has_nodes),
            Self::Quantified(pattern, _) | Self::Captured(pattern, _) | Self::Field(_, pattern) => {
                pattern.has_nodes()
            }
            Self::Predicate => false,
        }
    }

    /// Remove everything that has no nodes, except from alternations.
    fn without_predicates(&self) -> Option<Self> {
        if !self.has_nodes() {
            return None;
        }
        let inner = |pattern: &Self| pattern.without_predicates().map(Box::new);
        Some(match self {
            Self::Node(node) => Self::Node(node.without_predicates()),
            Self::Group(items) => Self::Group(items_without_predicates(items).0),
            Self::Alternation(branches) => {
                let branch = |branch: &Self| branch.without_predicates().unwrap_or(Self::Predicate);
                Self::Alternation(branches.iter().map(branch).collect())
            }
            Self::Quantified(pattern, quantifier) => Self::Quantified(inner(pattern)?, *quantifier),
            Self::Captured(pattern, name) => Self::Captured(inner(pattern)?, name.clone()),
            Self::Field(name, pattern) => Self::Field(name.clone(), inner(pattern)?),
            Self::Predicate => return None,
        })
    }

    /// Find every way to match this pattern, where `gap` is what is allowed between the
    /// position `from` and the first matched node.
    fn runs(&self, siblings: &[TreeNode], from: usize, gap: Gap) -> HashSet<Run> {
        match self {
            Self::Node(node) => candidates(siblings, from, gap)
                .flat_map(|position| node.runs_at(siblings, position))
                .collect(),
            Self::Group(items) => sequence_runs(items, siblings, from, gap),
            Self::Alternation(branches) => branches
                .iter()
                .flat_map(|branch| branch.runs(siblings, from, gap))
                .collect(),
            Self::Quantified(pattern, quantifier) => {
                pattern.quantified_runs(*quantifier, siblings, from, gap)
            }
            Self::Captured(pattern, name) => {
                let runs = pattern.runs(siblings, from, gap).into_iter();
                runs.map(|mut run| {
                    let ids = run
                        .heads
                        .iter()
                        .map(|&head| (name.clone(), siblings[head].id));
                    run.captures.extend(ids);
                    run
                })
                .collect()
            }
            Self::Field(name, pattern) => {
                let has_field = |&head: &usize| siblings[head].field.as_ref() == Some(name);
                let mut runs = pattern.runs(siblings, from, gap);
                runs.retain(|run| run.heads.iter().all(has_field));
                runs
            }
            Self::Predicate => HashSet::from([Run::default()]),
        }
    }

    fn quantified_runs(
        &self,
        quantifier: Quantifier,
        siblings: &[TreeNode],
        from: usize,
        gap: Gap,
    ) -> HashSet<Run> {
        let mut result = self.runs(siblings, from, gap);
        let mut pending = result.iter().cloned().collect::<Vec<_>>();
        if quantifier != Quantifier::OneOrMore {
            result.insert(Run::default());
        }
        if quantifier == Quantifier::ZeroOrOne {
            return result;
        }
        while let Some(run) = pending.pop() {
            let Some((_, last)) = run.span else { continue };
            for next in self.runs(siblings, last + 1, Gap::Nothing) {
                let mut repeated = run.then(&next);
                repeated.heads.extend_from_slice(&next.heads);
                if next.span.is_some() && result.insert(repeated.clone()) {
                    pending.push(repeated);
                }
            }
        }
        result
    }
}

impl NodePattern {
    fn without_predicates(&self) -> Self {
        let (children, has_anchor_at_end) = items_without_predicates(&self.children);
        Self {
            children,
            has_end_anchor: self.has_end_anchor || has_anchor_at_end,
            ..self.clone()
        }
    }

    fn matches_node(&self, node: &TreeNode) -> bool {
        let matches_kind = match &self.kind {
            Some(kind) => *kind == node.kind && self.is_named == node.is_named,
            None => (node.is_named || !self.is_named) && node.kind != "ERROR",
        };
        let has_field = |child: &TreeNode| {
            let field = child.field.as_ref();
            field.is_some_and(|field| self.negated_fields.contains(field))
        };
        matches_kind && !node.children.iter().any(has_field)
    }

    fn runs_at(&self, siblings: &[TreeNode], position: usize) -> Vec<Run> {
        let node = &siblings[position];
        if !self.matches_node(node) {
            return Vec::new();
        }
        let is_fully_anchored =
            !self.children.is_empty() && self.children.iter().all(|item| item.is_anchored);
        let is_at_end = |run: &Run| {
            let last = match run.span {
                Some((_, last)) => last + 1,
                None if is_fully_anchored => 0,
                None => node.children.len(),
            };
            !node.children[last..].iter().any(|child| child.is_named)
        };
        let mut children = sequence_runs(&self.children, &node.children, 0, Gap::AnyNodes);
        if self.has_end_anchor {
            children.retain(is_at_end);
        }
        let to_run = |children: Run| Run {
            span: Some((position, position)),
            ends_with_any_node: self.kind.is_none() && !self.is_named,
            heads: vec![position],
            captures: children.captures,
        };
        children.into_iter().map(to_run).collect()
    }
}

/// Remove the items without nodes from a sequence. Their anchors move to the next item. Also
/// return whether there is an anchor left after the last item.
fn items_without_predicates(items: &[Item]) -> (Vec<Item>, bool) {
    let mut result = Vec::new();
    let mut is_anchored = false;
    for item in items {
        is_anchored |= item.is_anchored;
        let Some(pattern) = item.pattern.without_predicates() else {
            continue;
        };
        result.push(Item {
            is_anchored,
            pattern,
        });
        is_anchored = false;
    }
    (result, is_anchored)
}

/// Get the positions where the next node can be.
fn candidates(siblings: &[TreeNode], from: usize, gap: Gap) -> impl Iterator<Item = usize> {
    let first_named = siblings[from..].iter().position(|node| node.is_named);
    let end = match gap {
        Gap::Start | Gap::AnyNodes => siblings.len(),
        Gap::AnonymousNodes => first_named.map_or(siblings.len(), |offset| from + offset + 1),
        Gap::Nothing => siblings.len().min(from + 1),
    };
    from..end
}

fn sequence_runs(items: &[Item], siblings: &[TreeNode], from: usize, gap: Gap) -> HashSet<Run> {
    // Next to each run is whether all of the separators since its last node are anchors.
    let starts_with_anchor = items.first().is_some_and(|item| item.is_anchored);
    let mut partial_runs = HashSet::from([(Run::default(), true)]);
    for (index, item) in items.iter().enumerate() {
        let mut next_partial_runs = HashSet::new();
        for (run, is_anchored) in partial_runs {
            let is_anchored = is_anchored && item.is_anchored;
            let (from, gap) = match run.span {
                None if gap == Gap::AnyNodes && starts_with_anchor => (from, Gap::AnonymousNodes),
                None => (from, gap),
                Some((_, last)) if !is_anchored => (last + 1, Gap::AnyNodes),
                Some((_, last)) if run.ends_with_any_node => (last + 1, Gap::Nothing),
                Some((_, last)) => (last + 1, Gap::AnonymousNodes),
            };
            for part in item.pattern.runs(siblings, from, gap) {
                let is_anchored = is_anchored || part.span.is_some();
                next_partial_runs.insert((add_part(&run, &part, index), is_anchored));
            }
        }
        partial_runs = next_partial_runs;
    }
    partial_runs.into_iter().map(|(run, _)| run).collect()
}

fn add_part(run: &Run, part: &Run, index: usize) -> Run {
    let mut result = run.then(part);
    let Some((first, _)) = part.span else {
        return result;
    };
    if run.span.is_none() {
        result.heads = if index == 0 {
            part.heads.clone()
        } else {
            vec![first]
        };
    }
    result
}

/// Get the captures of each run, without those that are all in another run.
fn longest_matches<'a>(runs: impl Iterator<Item = &'a Run>) -> Vec<Vec<Capture>> {
    let mut matches = HashSet::new();
    for run in runs {
        let mut captures = run.captures.clone();
        captures.sort_by_key(|(_, id)| *id);
        matches.insert(captures);
    }
    let is_longest = |captures: &&Vec<Capture>| {
        let is_longer = |other: &&Vec<Capture>| other != captures && contains(other, captures);
        !matches.iter().any(|other| is_longer(&other))
    };
    matches.iter().filter(is_longest).cloned().collect()
}

/// Whether a match has all of the captures of another match. Like the cursor, this does not
/// look for a capture among several on the same node.
fn contains(captures: &[Capture], others: &[Capture]) -> bool {
    let mut remaining = captures.iter();
    others.iter().all(|other| {
        let found = remaining.find(|capture| capture.1 >= other.1);
        found == Some(other)
    })
}
