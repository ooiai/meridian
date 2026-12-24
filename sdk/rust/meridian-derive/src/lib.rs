#![doc = include_str!("../README.md")]
use proc_macro::TokenStream;
use proc_macro2::TokenStream as Tokens;
use quote::quote;
use syn::{
    Data, DeriveInput, Error, Field, Fields, GenericArgument, LitStr, PathArguments, Result, Type,
    parse_macro_input,
};

/// Derives an inherent `meridian_fields()` returning (serde path, rule) pairs.
#[proc_macro_derive(MeridianConfig, attributes(meridian))]
pub fn derive(input: TokenStream) -> TokenStream {
    expand(parse_macro_input!(input as DeriveInput))
        .unwrap_or_else(Error::into_compile_error)
        .into()
}

fn expand(input: DeriveInput) -> Result<Tokens> {
    let name = &input.ident;
    let Data::Struct(data) = &input.data else {
        return Err(Error::new_spanned(name, "expected a named struct"));
    };
    let Fields::Named(fields) = &data.fields else {
        return Err(Error::new_spanned(name, "expected named fields"));
    };
    for attr in input.attrs.iter().filter(|a| a.path().is_ident("serde")) {
        attr.parse_nested_meta(|m| {
            if m.path.is_ident("default") || m.path.is_ident("deny_unknown_fields") {
                Ok(())
            } else if m.path.is_ident("remote") {
                if m.value()?.parse::<LitStr>()?.value() != "Self" {
                    return Err(m.error("only remote Self is supported"));
                }
                Ok(())
            } else {
                Err(m.error("use explicit serde field names for Meridian"))
            }
        })?;
    }
    let mut hot_type = None;
    let mut root_group = None;
    let mut target = None;
    let mut v1_hash = None;
    for attr in input.attrs.iter().filter(|a| a.path().is_ident("meridian")) {
        attr.parse_nested_meta(|m| {
            if m.path.is_ident("hot_type") && hot_type.is_none() {
                hot_type = Some(m.value()?.parse::<syn::Ident>()?);
            } else if m.path.is_ident("root_group") && root_group.is_none() {
                root_group = Some(m.value()?.parse::<LitStr>()?);
            } else if m.path.is_ident("target") && target.is_none() {
                target = Some(m.value()?.parse::<syn::Path>()?);
            } else if m.path.is_ident("v1_hash") && v1_hash.is_none() {
                v1_hash = Some(names(m.value()?)?);
            } else {
                return Err(m.error("unknown or duplicate Meridian container option"));
            }
            Ok(())
        })?;
    }
    let v1_hash = v1_hash.unwrap_or_else(|| quote!([]));
    let mut live = Vec::new();
    let mut conversions = Vec::new();
    let mut members = Vec::new();
    let rules = fields
        .named
        .iter()
        .map(|f| {
            let mut skip = false;
            let tokens = field(f, &mut live, &mut conversions, &mut skip)?;
            if !skip {
                members.push(&f.ident);
            } else if target.is_none() || hot_type.is_some() {
                return Err(Error::new_spanned(
                    f,
                    "skip_target requires a static target",
                ));
            }
            Ok(tokens)
        })
        .collect::<Result<Vec<_>>>()?;
    let adapter = if let Some(target) = target {
        if let Some(ty) = &hot_type {
            let updates: Vec<_> = live.iter().map(|(id, _)| id).collect();
            quote! {
                impl From<&#name> for #target {
                    fn from(input: &#name) -> Self {
                        Self { #(#members: input.#members.clone(),)* }
                    }
                }
                impl From<&#name> for #ty {
                    fn from(input: &#name) -> Self {
                        Self { #(#updates: input.#updates.clone(),)* }
                    }
                }
                impl #ty {
                    pub fn apply(self, current: &mut ::std::sync::Arc<#target>) -> bool {
                        if true #(&& current.#updates == self.#updates)* { return false; }
                        let next = ::std::sync::Arc::make_mut(current);
                        #(next.#updates = self.#updates;)*
                        true
                    }
                }
            }
        } else {
            quote! {
                impl From<#name> for #target {
                    fn from(input: #name) -> Self {
                        Self { #(#members: input.#members,)* }
                    }
                }
            }
        }
    } else {
        quote!()
    };
    let hot = if let Some(ty) = hot_type {
        if live.is_empty() || !input.generics.params.is_empty() {
            return Err(Error::new_spanned(
                name,
                "hot_type requires hot fields on a concrete struct",
            ));
        }
        let vis = &input.vis;
        let live = live.iter().map(|(_, tokens)| tokens);
        quote! {
            #[derive(::serde::Deserialize)]
            #[serde(deny_unknown_fields)]
            #vis struct #ty { #(#live,)* }
        }
    } else {
        quote!()
    };
    let root = root_group.map(|group| {
        quote! {
            for (path, rule) in &mut fields {
                if !path.contains('.') && rule.get("$group").is_none() {
                    rule["$group"] = ::serde_json::json!(#group);
                }
            }
        }
    });
    let (impl_g, ty_g, where_c) = input.generics.split_for_impl();
    Ok(quote! {
        #hot
        #adapter
        impl #impl_g #name #ty_g #where_c {
            pub const MERIDIAN_V1_HASH: &'static [&'static str] = &#v1_hash;
            #[doc(hidden)]
            pub fn meridian_conversions(mut _register: impl FnMut(
                &'static str, ::std::vec::Vec<(::std::string::String, ::serde_json::Value)>,
                fn(::serde_json::Value) -> ::serde_json::Result<::serde_json::Value>
            )) {
                #(#conversions)*
            }
            pub fn meridian_fields() -> ::std::vec::Vec<(::std::string::String, ::serde_json::Value)> {
                let mut fields: ::std::vec::Vec<(::std::string::String, ::serde_json::Value)> = ::std::vec::Vec::new();
                #(#rules)*
                #root
                fields
            }
        }
    })
}

fn type_parts(ty: &Type) -> Result<(String, Option<&Type>)> {
    let Type::Path(path) = ty else {
        return Err(Error::new_spanned(ty, "expected a configuration type"));
    };
    let part = path.path.segments.last().unwrap();
    let inner = match &part.arguments {
        PathArguments::AngleBracketed(args) => match args.args.first() {
            Some(GenericArgument::Type(t)) => Some(t),
            _ => None,
        },
        _ => None,
    };
    Ok((part.ident.to_string(), inner))
}

fn names(input: syn::parse::ParseStream) -> Result<Tokens> {
    let items;
    syn::bracketed!(items in input);
    let names = items.parse_terminated(|s| s.parse::<LitStr>(), syn::Token![,])?;
    Ok(quote!([#names]))
}

fn section(base: &Type, name: &str) -> Tokens {
    quote! {
        for (key, rule) in <#base>::meridian_fields() {
            fields.push((::std::format!("{}.{}", #name, key), rule));
        }
    }
}

// Catch common omissions. Only explicit policies classify credentials.
fn sensitive(name: &str) -> bool {
    let name = name.to_ascii_lowercase().replace('-', "_");
    [
        "password",
        "secret",
        "token",
        "api_key",
        "private_key",
        "access_key",
        "dsn",
        "url",
    ]
    .iter()
    .any(|suffix| {
        name.strip_suffix(suffix)
            .is_some_and(|part| part.is_empty() || part.ends_with('_'))
    })
}

fn field(
    f: &Field,
    live: &mut Vec<(syn::Ident, Tokens)>,
    conversions: &mut Vec<Tokens>,
    skip: &mut bool,
) -> Result<Tokens> {
    let rust_name = syn::ext::IdentExt::unraw(f.ident.as_ref().unwrap()).to_string();
    let mut name = rust_name.clone();
    let mut flatten = false;
    let mut defaulted = false;
    for attr in f.attrs.iter().filter(|a| a.path().is_ident("serde")) {
        attr.parse_nested_meta(|m| {
            if m.path.is_ident("rename") {
                name = m.value()?.parse::<LitStr>()?.value();
            } else if m.path.is_ident("flatten") {
                flatten = true;
            } else if m.path.is_ident("alias") {
                m.value()?.parse::<LitStr>()?;
            } else if m.path.is_ident("default") {
                defaulted = true;
                if m.input.peek(syn::Token![=]) {
                    m.value()?.parse::<LitStr>()?;
                }
            } else {
                return Err(m.error("unsupported serde field attribute for Meridian"));
            }
            Ok(())
        })?;
    }
    if name.is_empty() || name.contains('.') {
        return Err(Error::new_spanned(f, "expected one path segment"));
    }
    let (outer, inner) = type_parts(&f.ty)?;
    let mut nullable = outer == "Option";
    let base = if nullable {
        inner.ok_or_else(|| Error::new_spanned(f, "missing Option type"))?
    } else {
        &f.ty
    };
    let mut options = Vec::new();
    let mut policy = None;
    let mut custom = None;
    let mut records = None;
    let mut legacy = None;
    let mut layout = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for attr in f.attrs.iter().filter(|a| a.path().is_ident("meridian")) {
        attr.parse_nested_meta(|m| {
            let key = m
                .path
                .get_ident()
                .ok_or_else(|| m.error("expected option name"))?
                .to_string();
            if !seen.insert(key.clone()) {
                return Err(m.error("duplicate Meridian option"));
            }
            match key.as_str() {
                "v1_group" | "v1_key" => {
                    let attr = format!("${key}");
                    let value = m.value()?.parse::<LitStr>()?;
                    layout.push(quote!(rule[#attr] = ::serde_json::json!(#value);));
                }
                "deployment" => layout.push(quote!(rule["$deployment"] = ::serde_json::json!(if _path.contains('.') {"root"} else {"leaf"});)),
                "v1_flat" => layout.push(quote!(rule["$v1_key"] = ::serde_json::json!(_path);)),
                "skip_target" => *skip = true,
                "legacy" => legacy = Some(m.value()?.parse::<syn::Path>()?),
                "revealable" => options.push(quote!("revealable": true)),
                "records" => records = Some(m.value()?.parse::<syn::Path>()?),
                "defaults" | "identity" => (),
                "with" => custom = Some(m.value()?.parse::<syn::Path>()?),
                "section" | "secret" | "managed" | "restart" | "hot" => {
                    if policy.replace(key).is_some() {
                        return Err(m.error("conflicting field policies"));
                    }
                }
                "group" => {
                    let group: LitStr = m.value()?.parse()?;
                    options.push(quote!("$group": #group));
                }
                "overridable" | "instance_id" => options.push(quote!("$override": #key)),
                "nullable" => nullable = true,
                "optional" => options.push(quote!( "optional": true )),
                "min" | "max" | "format" | "choices" | "requires" => {
                    let input = m.value()?;
                    let expr = match key.as_str() {
                        "min" | "max" => {
                            let value: syn::LitInt = input.parse()?;
                            let value = value.base10_parse::<i64>()?;
                            quote!(#value)
                        }
                        "format" => {
                            let value: LitStr = input.parse()?;
                            quote!(#value)
                        }
                        _ => names(input)?,
                    };
                    options.push(quote!( #key: (#expr) ));
                }
                "cases" => {
                    let mut cases = Vec::new();
                    m.parse_nested_meta(|case| {
                        let id = case
                            .path
                            .get_ident()
                            .ok_or_else(|| case.error("expected case name"))?
                            .to_string();
                        let expr = names(case.value()?)?;
                        cases.push(quote!(#id: (#expr)));
                        Ok(())
                    })?;
                    options.push(quote!("cases": {#(#cases),*}));
                }
                _ => return Err(m.error("unsupported Meridian option")),
            }
            Ok(())
        })?;
    }
    if seen.contains("v1_flat") && seen.contains("v1_key") {
        return Err(Error::new_spanned(f, "conflicting v1 aliases"));
    }
    if seen.contains("deployment") && policy.as_deref() == Some("secret") {
        return Err(Error::new_spanned(
            f,
            "a secret cannot be a deployment field",
        ));
    }
    seen.remove("skip_target");
    if seen.contains("revealable")
        && (policy.as_deref() != Some("secret")
            || seen.contains("format")
            || type_parts(base)?.0 != "String")
    {
        return Err(Error::new_spanned(
            f,
            "revealable requires a plain secret string",
        ));
    }
    if let Some(old) = legacy {
        if flatten
            || nullable
            || seen
                .iter()
                .any(|key| !matches!(key.as_str(), "legacy" | "v1_group"))
        {
            return Err(Error::new_spanned(f, "legacy requires a required section"));
        }
        conversions.push(quote! {
            _register(#name, #old::meridian_fields(), |value| {
                ::serde_json::to_value(::serde_json::from_value::<#base>(value)?)
            });
        });
        seen.remove("legacy");
        policy = Some("section".into());
    }
    let startup_only = ["deployment", "overridable", "instance_id", "v1_key"]
        .iter()
        .any(|key| seen.contains(*key));
    for key in ["deployment", "v1_group", "v1_key", "v1_flat"] {
        seen.remove(key);
    }
    let emit = |body: Tokens| -> Result<Tokens> {
        if layout.is_empty() {
            return Ok(body);
        }
        Ok(quote! {
            let offset = fields.len();
            #body
            for (_path, rule) in &mut fields[offset..] { #(#layout)* }
        })
    };
    if seen.contains("defaults") {
        if !flatten || seen.len() != 1 {
            return Err(Error::new_spanned(
                f,
                "defaults requires a flattened external type",
            ));
        }
        return emit(quote! {
            let defaults = ::serde_json::to_value(<#base>::default()).expect("serializable defaults");
            for (group, values) in defaults.as_object().expect("default sections") {
                for (key, value) in values.as_object().expect("default fields") {
                    let kind = match value {
                        ::serde_json::Value::String(_) => "string",
                        ::serde_json::Value::Bool(_) => "boolean",
                        ::serde_json::Value::Number(v) if v.is_i64() => "integer",
                        _ => panic!("unsupported default field {group}.{key}"),
                    };
                    fields.push((::std::format!("{group}.{key}"), ::serde_json::json!({
                        "kind":kind,"mode":"restart","nullable":true,"access":"managed","$default_object":true
                    })));
                }
            }
        });
    }
    if let Some(row) = records {
        if flatten || seen.len() != 1 {
            return Err(Error::new_spanned(f, "records supplies the complete rule"));
        }
        return emit(quote! {
            let mut columns = Vec::new();
            let mut private = Vec::new();
            let mut revealable = true;
            let mut lists = Vec::new();
            let mut identity = None;
            for (key, rule) in <#row>::meridian_fields() {
                if rule["$identity"] == true {
                    assert!(identity.replace(key.clone()).is_none(), "duplicate record identity");
                }
                if rule["access"] == "secret" {
                    revealable &= rule["revealable"] == true;
                    private.push(key);
                }
                else {
                    if rule["kind"] == "array" {lists.push(key.clone());}
                    columns.push(key);
                }
            }
            let mut record = ::serde_json::json!({
                "kind":"array","mode":"coordinated","format":"records","identity":identity.expect("missing record identity"),
                "access":"secret","columns":columns,"private":private,"lists":lists
            });
            if revealable && !private.is_empty() {
                record["revealable"] = ::serde_json::json!(true);
            }
            fields.push((::std::string::String::from(#name), record));
        });
    }
    if seen.contains("identity") {
        if nullable || type_parts(base)?.0 != "String" || policy.as_deref() != Some("managed") {
            return Err(Error::new_spanned(
                f,
                "record identity requires a managed String",
            ));
        }
        options.push(quote!("$identity":true));
    }
    if let Some(provider) = custom {
        if seen.len() != 1 {
            return Err(Error::new_spanned(f, "with supplies the complete rule"));
        }
        return emit(if flatten {
            quote! { fields.extend(#provider()); }
        } else {
            quote! { fields.push((::std::string::String::from(#name), #provider())); }
        });
    }
    if flatten {
        return Err(Error::new_spanned(f, "use with for flattened fields"));
    }
    let (kind, element) = type_parts(base)?;
    if policy.as_deref() == Some("section") && seen.len() > 1 {
        return Err(Error::new_spanned(f, "declare rules on section members"));
    }
    let wire = match kind.as_str() {
        _ if policy.as_deref() == Some("section") => return emit(section(base, &name)),
        "String" | "SocketAddr" => "string",
        "u8" | "u16" | "u32" | "u64" | "usize" | "i8" | "i16" | "i32" | "i64" | "isize" => {
            "integer"
        }
        "bool" => "boolean",
        "Vec"
            if element
                .map(type_parts)
                .transpose()?
                .is_some_and(|(k, _)| k == "String") =>
        {
            if seen.contains("format") {
                return Err(Error::new_spanned(
                    f,
                    "Vec<String> already has the strings format",
                ));
            }
            options.push(quote!("format":"strings"));
            "array"
        }
        _ if seen.is_empty() && kind != "Vec" => return emit(section(base, &name)),
        _ => {
            return Err(Error::new_spanned(
                base,
                "unsupported field type, use section for a nested struct",
            ));
        }
    };
    // Explicit policies retain the previous distinction between nullable and optional.
    if policy.is_none() {
        if sensitive(&name) || sensitive(&rust_name) {
            return Err(Error::new_spanned(
                f,
                "declare an explicit Meridian policy for a potentially sensitive field",
            ));
        }
        if (outer == "Option" || defaulted) && !seen.contains("optional") {
            options.push(quote!("optional":true));
        }
        // Only console-editable scalars can be refreshed without reconstructing resources.
        policy = Some(
            if startup_only || wire == "array" || kind == "SocketAddr" {
                "restart"
            } else {
                "hot"
            }
            .into(),
        );
    }
    if (seen.contains("overridable") || seen.contains("instance_id"))
        && policy.as_deref() != Some("restart")
    {
        return Err(Error::new_spanned(f, "instance overrides require restart"));
    }
    if seen.contains("instance_id") && (seen.contains("overridable") || kind != "String") {
        return Err(Error::new_spanned(
            f,
            "instance_id requires a string and implies overridable",
        ));
    }
    let mode = match policy.as_deref() {
        Some("secret") => {
            options.push(quote!("access":"secret"));
            "coordinated"
        }
        Some("managed") => {
            options.push(quote!("access":"managed"));
            "coordinated"
        }
        Some("restart") => {
            options.push(quote!("access":"managed"));
            "restart"
        }
        Some("hot") if wire != "array" => {
            let ident = &f.ident;
            let ty = &f.ty;
            let attrs = f.attrs.iter().filter(|a| a.path().is_ident("serde"));
            live.push((ident.clone().unwrap(), quote!(#(#attrs)* pub #ident: #ty)));
            options.push(quote!("editable":true));
            "hot"
        }
        _ => {
            return Err(Error::new_spanned(
                f,
                "select secret, managed, restart, or hot for this field",
            ));
        }
    };
    if nullable {
        options.push(quote!("nullable":true));
    }
    emit(quote! {
        fields.push((::std::string::String::from(#name), ::serde_json::json!({
            "kind":#wire, "mode":#mode, #(#options),*
        })));
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use syn::parse_quote;

    #[test]
    fn rejects_conflicting_policies_and_implicit_credentials() {
        for input in [
            parse_quote!(
                struct A {
                    #[meridian(secret, revealable)]
                    value: usize,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(secret, revealable, format = "redis_plaintext")]
                    value: String,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(managed, revealable)]
                    value: String,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(revealable)]
                    value: String,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(skip_target)]
                    value: String,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(legacy = Old)]
                    value: Option<Section>,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(secret, deployment)]
                    value: String,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(identity, managed)]
                    value: u32,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(v1_flat, v1_key = "old")]
                    value: String,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(secret, overridable)]
                    value: String,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(restart, instance_id)]
                    value: u64,
                }
            ),
            parse_quote!(
                #[meridian(hot_type=Empty)]
                struct A {
                    #[meridian(restart)]
                    value: u64,
                }
            ),
            parse_quote!(
                struct A {
                    #[serde(rename = "value")]
                    smtp_password: String,
                }
            ),
            parse_quote!(
                struct A {
                    token: Option<String>,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(secret, hot)]
                    value: String,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(managed, min = 1, min = 2)]
                    value: usize,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(section, optional)]
                    value: Nested,
                }
            ),
            parse_quote!(
                struct A {
                    #[meridian(managed)]
                    value: Vec<u8>,
                }
            ),
            parse_quote!(
                struct A {
                    #[serde(flatten)]
                    #[meridian(managed)]
                    value: External,
                }
            ),
        ] {
            assert!(expand(input).is_err());
        }
    }
}
