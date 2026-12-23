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
            if m.path.is_ident("default") {
                Ok(())
            } else {
                Err(m.error("use explicit serde field names for Meridian"))
            }
        })?;
    }
    let rules = fields.named.iter().map(field).collect::<Result<Vec<_>>>()?;
    let (impl_g, ty_g, where_c) = input.generics.split_for_impl();
    Ok(quote! {
        impl #impl_g #name #ty_g #where_c {
            pub fn meridian_fields() -> ::std::vec::Vec<(::std::string::String, ::serde_json::Value)> {
                let mut fields = ::std::vec::Vec::new();
                #(#rules)*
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

fn field(f: &Field) -> Result<Tokens> {
    let mut name = syn::ext::IdentExt::unraw(f.ident.as_ref().unwrap()).to_string();
    let mut flatten = false;
    for attr in f.attrs.iter().filter(|a| a.path().is_ident("serde")) {
        attr.parse_nested_meta(|m| {
            if m.path.is_ident("rename") {
                name = m.value()?.parse::<LitStr>()?.value();
            } else if m.path.is_ident("flatten") {
                flatten = true;
            } else if m.path.is_ident("default") {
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
                "with" => custom = Some(m.value()?.parse::<syn::Path>()?),
                "section" | "secret" | "managed" | "restart" | "hot" => {
                    if policy.replace(key).is_some() {
                        return Err(m.error("conflicting field policies"));
                    }
                }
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
    if let Some(provider) = custom {
        if seen.len() != 1 {
            return Err(Error::new_spanned(f, "with supplies the complete rule"));
        }
        return Ok(if flatten {
            quote! { fields.extend(#provider()); }
        } else {
            quote! { fields.push((::std::string::String::from(#name), #provider())); }
        });
    }
    if flatten {
        return Err(Error::new_spanned(f, "use with for flattened fields"));
    }
    if policy.as_deref() == Some("section") {
        if seen.len() != 1 {
            return Err(Error::new_spanned(f, "declare rules on section members"));
        }
        return Ok(quote! {
            for (key,rule) in <#base>::meridian_fields() {
                fields.push((::std::format!("{}.{}",#name,key),rule));
            }
        });
    }
    let (kind, element) = type_parts(base)?;
    let wire = match kind.as_str() {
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
        _ => {
            return Err(Error::new_spanned(
                base,
                "unsupported field type, use section for a nested struct",
            ));
        }
    };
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
    Ok(quote! {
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
    fn rejects_ambiguous_or_unclassified_fields() {
        for input in [
            parse_quote!(
                struct A {
                    value: String,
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
