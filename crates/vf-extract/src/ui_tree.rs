//! OS accessibility UI tree extraction: Windows UI Automation via `windows`,
//! Linux AT-SPI via `atspi`.

use anyhow::Result;
use chrono::Local;
use vf_core::{UiNode, UiTreeBlock};

pub fn platform_source() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "windows-uia"
    }
    #[cfg(target_os = "linux")]
    {
        "atspi"
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        "unavailable"
    }
}

/// Capture the active window accessibility tree. Returns a descriptive error if the
/// accessibility bus / UIA is unavailable so callers can degrade gracefully.
pub fn capture_ui_tree() -> Result<UiTreeBlock> {
    #[cfg(target_os = "windows")]
    {
        windows_impl::capture()
    }
    #[cfg(target_os = "linux")]
    {
        linux_impl::capture()
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        Err(anyhow::anyhow!("UI accessibility capture is not supported on this platform"))
    }
}

/// Never-fails variant returning an `unavailable` block with the error recorded in the window name.
pub fn capture_ui_tree_or_fallback() -> UiTreeBlock {
    match capture_ui_tree() {
        Ok(tree) => tree,
        Err(err) => UiTreeBlock {
            source: format!("{}-unavailable", platform_source()),
            captured_at: Local::now().to_rfc3339(),
            window: format!("unavailable: {err}"),
            node_count: 0,
            tree: UiNode {
                role: "root".into(),
                name: String::new(),
                value: None,
                bounds: None,
                children: Vec::new(),
            },
        },
    }
}

fn count_nodes(node: &UiNode) -> usize {
    1 + node.children.iter().map(count_nodes).sum::<usize>()
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::*;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationCondition, IUIAutomationElement,
        TreeScope_Children,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    const MAX_DEPTH: usize = 8;
    const MAX_NODES: usize = 400;
    const MAX_CHILDREN: usize = 64;

    fn control_type_name(control_type: i32) -> &'static str {
        match control_type {
            50000 => "Button",
            50001 => "Calendar",
            50002 => "CheckBox",
            50003 => "ComboBox",
            50004 => "Edit",
            50005 => "Hyperlink",
            50006 => "Image",
            50007 => "ListItem",
            50008 => "List",
            50009 => "Menu",
            50010 => "MenuBar",
            50011 => "MenuItem",
            50012 => "ProgressBar",
            50013 => "RadioButton",
            50014 => "ScrollBar",
            50015 => "Slider",
            50016 => "Spinner",
            50017 => "StatusBar",
            50018 => "Tab",
            50019 => "TabItem",
            50020 => "Text",
            50021 => "ToolBar",
            50022 => "ToolTip",
            50023 => "Tree",
            50024 => "TreeItem",
            50025 => "Custom",
            50026 => "Group",
            50027 => "Thumb",
            50028 => "DataGrid",
            50029 => "DataItem",
            50030 => "Document",
            50031 => "SplitButton",
            50032 => "Window",
            50033 => "Pane",
            50034 => "Header",
            50035 => "HeaderItem",
            50036 => "Table",
            50037 => "TitleBar",
            50038 => "Separator",
            50039 => "SemanticZoom",
            50040 => "AppBar",
            _ => "Unknown",
        }
    }

    unsafe fn walk(
        true_cond: &IUIAutomationCondition,
        element: &IUIAutomationElement,
        depth: usize,
        budget: &mut usize,
    ) -> Option<UiNode> {
        if *budget == 0 {
            return None;
        }
        *budget -= 1;
        let name = element
            .CurrentName()
            .map(|b| b.display().to_string())
            .unwrap_or_default();
        let control_type = element
            .CurrentControlType()
            .map(|c| c.0)
            .unwrap_or(0);
        let role = control_type_name(control_type).to_string();
        let bounds = element.CurrentBoundingRectangle().ok().map(|r| {
            [
                r.left,
                r.top,
                r.right.saturating_sub(r.left),
                r.bottom.saturating_sub(r.top),
            ]
        });
        let mut children = Vec::new();
        if depth < MAX_DEPTH && *budget > 0 {
            if let Ok(array) = element.FindAll(TreeScope_Children, true_cond) {
                let len = array.Length().unwrap_or(0).clamp(0, MAX_CHILDREN as i32);
                for i in 0..len {
                    if *budget == 0 {
                        break;
                    }
                    if let Ok(child) = array.GetElement(i) {
                        if let Some(node) = walk(true_cond, &child, depth + 1, budget) {
                            // Skip completely empty leaf panes/custom nodes to keep payloads compact.
                            let is_leaf = node.children.is_empty();
                            let empty_name = node.name.trim().is_empty();
                            if !(is_leaf && empty_name && matches!(node.role.as_str(), "Pane" | "Custom" | "Group" | "Unknown")) {
                                children.push(node);
                            }
                        }
                    }
                }
            }
        }
        Some(UiNode {
            role,
            name,
            value: None,
            bounds,
            children,
        })
    }

    pub fn capture() -> Result<UiTreeBlock> {
        unsafe {
            let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            let should_uninit = hr.is_ok();
            let result = (|| -> Result<UiTreeBlock> {
                let automation: IUIAutomation =
                    CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
                let true_cond = automation.CreateTrueCondition()?;
                let foreground = GetForegroundWindow();
                let root_element = if !foreground.0.is_null() {
                    automation
                        .ElementFromHandle(foreground)
                        .or_else(|_| automation.GetRootElement())?
                } else {
                    automation.GetRootElement()?
                };
                let mut budget = MAX_NODES;
                let tree = walk(&true_cond, &root_element, 0, &mut budget).unwrap_or(UiNode {
                    role: "root".into(),
                    name: String::new(),
                    value: None,
                    bounds: None,
                    children: Vec::new(),
                });
                let window = tree.name.clone();
                let node_count = count_nodes(&tree);
                Ok(UiTreeBlock {
                    source: "windows-uia".into(),
                    captured_at: Local::now().to_rfc3339(),
                    window,
                    node_count,
                    tree,
                })
            })();
            if should_uninit {
                CoUninitialize();
            }
            result
        }
    }
}

#[cfg(target_os = "linux")]
mod linux_impl {
    use super::*;
    use atspi::proxy::accessible::ObjectRefExt;
    use atspi::{AccessibilityConnection, ObjectRefOwned};
    use std::future::Future;
    use std::pin::Pin;

    const MAX_DEPTH: usize = 8;
    const MAX_NODES: usize = 400;

    fn walk<'a>(
        zconn: &'a zbus::Connection,
        obj: ObjectRefOwned,
        depth: usize,
        budget: &'a mut usize,
    ) -> Pin<Box<dyn Future<Output = UiNode> + Send + 'a>> {
        Box::pin(async move {
            if *budget == 0 || depth > MAX_DEPTH {
                return UiNode {
                    role: "Unknown".into(),
                    name: String::new(),
                    value: None,
                    bounds: None,
                    children: Vec::new(),
                };
            }
            let proxy = match obj.as_accessible_proxy(zconn).await {
                Ok(proxy) => proxy,
                Err(_) => {
                    return UiNode {
                        role: "Unknown".into(),
                        name: String::new(),
                        value: None,
                        bounds: None,
                        children: Vec::new(),
                    }
                }
            };
            *budget -= 1;
            let role = proxy.get_role_name().await.unwrap_or_else(|_| "unknown".into());
            let name = proxy.name().await.unwrap_or_default();
            let description = proxy.description().await.ok().filter(|s| !s.is_empty());
            let mut children = Vec::new();
            if depth < MAX_DEPTH && *budget > 0 {
                if let Ok(refs) = proxy.get_children().await {
                    for child in refs.into_iter().take(64) {
                        if child.is_null() {
                            continue;
                        }
                        if *budget == 0 {
                            break;
                        }
                        children.push(walk(zconn, child, depth + 1, budget).await);
                    }
                }
            }
            UiNode {
                role,
                name,
                value: description,
                bounds: None,
                children,
            }
        })
    }

    async fn capture_async() -> Result<UiTreeBlock> {
        let conn = AccessibilityConnection::new().await?;
        let registry = conn.root_accessible_on_registry().await?;
        let zconn = registry.inner().connection().clone();
        let apps = registry.get_children().await?;
        let mut budget = MAX_NODES;
        let mut app_nodes = Vec::new();
        for app_ref in apps.into_iter().take(12) {
            if app_ref.is_null() || budget == 0 {
                continue;
            }
            app_nodes.push(walk(&zconn, app_ref, 1, &mut budget).await);
        }
        let tree = UiNode {
            role: "desktop".into(),
            name: "AT-SPI registry".into(),
            value: None,
            bounds: None,
            children: app_nodes,
        };
        let node_count = count_nodes(&tree);
        Ok(UiTreeBlock {
            source: "atspi".into(),
            captured_at: Local::now().to_rfc3339(),
            window: "AT-SPI accessibility tree".into(),
            node_count,
            tree,
        })
    }

    pub fn capture() -> Result<UiTreeBlock> {
        // Build a small current-thread runtime; safe even when called from a non-async thread.
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        rt.block_on(capture_async())
    }
}
