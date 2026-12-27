pub mod commands;
pub mod delivery;
pub mod mentions;
pub mod store;
pub mod types;

#[cfg(test)]
mod tests;

pub use commands::{
    __cmd__create_agent_group, __cmd__delete_agent_group, __cmd__list_agent_groups,
    __cmd__load_agent_group_messages, __cmd__post_agent_group_message,
    __cmd__stop_agent_group_cascade, __cmd__update_agent_group, create_agent_group,
    delete_agent_group, list_agent_groups, load_agent_group_messages, post_agent_group_message,
    stop_agent_group_cascade, update_agent_group,
};
pub(crate) use commands::{list_agent_groups_sync, load_agent_group_messages_sync};
pub use delivery::{
    build_group_room_turn_prompt, emit_group_room_updated, should_dispatch_group_turn,
    spawn_group_room_dispatch, spawn_group_room_dispatch_with_origin,
};
pub use mentions::resolve_group_turn_targets;
pub use store::stop_agent_group_cascade_at;
pub use types::{
    default_reply_mode, is_halted_by_cascade_stop, normalize_reply_mode, AgentGroupMessage,
    AgentGroupPostResult, AgentGroupRoom, AgentGroupRoutingReceipt, DEFAULT_REPLY_MODE,
    MAX_GROUP_TURN_DEPTH,
};
