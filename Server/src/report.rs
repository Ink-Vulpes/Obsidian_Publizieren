//! "Report an error" on notes: reports are mailed via SMTP to the address(es)
//! in `reports.recipient`. Each user may send `reports.max_per_hour` reports per hour.

use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

use anyhow::{anyhow, Context};
use lettre::{
    message::{header::ContentType, Mailbox},
    transport::smtp::authentication::Credentials,
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
};

use crate::config::Config;

/// What a user reported; built and checked by the route.
pub struct Report {
    pub kind: String,
    pub message: String,
    pub quote: String,
    pub contact: Option<Mailbox>,
    /// Note or page title.
    pub title: String,
    /// Vault path when the report is about a note.
    pub note_path: Option<String>,
    pub url: String,
    pub username: String,
    pub language: String,
    pub user_agent: String,
}

pub struct Reporter {
    transport: Option<AsyncSmtpTransport<Tokio1Executor>>,
    from: Option<Mailbox>,
    to: Vec<Mailbox>,
    site_title: String,
    max_per_hour: usize,
    recent: Mutex<HashMap<u32, Vec<Instant>>>,
}

impl Reporter {
    pub fn new(config: &Config) -> Self {
        let mut r = Self {
            transport: None,
            from: None,
            to: Vec::new(),
            site_title: config.server.site_title.clone(),
            max_per_hour: config.reports.max_per_hour.max(1) as usize,
            recent: Mutex::new(HashMap::new()),
        };
        if !config.reports.enabled {
            return r;
        }
        if !config.reports_usable() {
            tracing::warn!("reports.enabled is set, but reports.recipient, mail.smtp_host or mail.from is missing — reports are off");
            return r;
        }
        match Self::build(config) {
            Ok((transport, from, to)) => {
                tracing::info!("Error reports are mailed to {}", config.reports.recipient.trim());
                r.transport = Some(transport);
                r.from = Some(from);
                r.to = to;
            }
            Err(e) => tracing::error!("Error reports are off: {e:#}"),
        }
        r
    }

    fn build(config: &Config) -> anyhow::Result<(AsyncSmtpTransport<Tokio1Executor>, Mailbox, Vec<Mailbox>)> {
        let m = &config.mail;
        let from: Mailbox = m.from.trim().parse().with_context(|| format!("invalid mail.from \"{}\"", m.from))?;
        let to = config
            .reports
            .recipient
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.parse::<Mailbox>().with_context(|| format!("invalid reports.recipient \"{s}\"")))
            .collect::<anyhow::Result<Vec<_>>>()?;

        let host = m.smtp_host.trim();
        let mut builder = match m.security.trim().to_ascii_lowercase().as_str() {
            "tls" | "ssl" => AsyncSmtpTransport::<Tokio1Executor>::relay(host)?,
            "starttls" | "" => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(host)?,
            "none" => AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host),
            other => return Err(anyhow!("unknown mail.security \"{other}\" (starttls, tls or none)")),
        }
        .port(m.smtp_port)
        .timeout(Some(Duration::from_secs(m.timeout_seconds.max(1))));
        if let Some(user) = m.username.as_deref().filter(|u| !u.is_empty()) {
            builder = builder.credentials(Credentials::new(user.to_string(), m.password.clone().unwrap_or_default()));
        }
        Ok((builder.build(), from, to))
    }

    pub fn enabled(&self) -> bool {
        self.transport.is_some()
    }

    /// Counts a report for the user; false when the hourly limit is reached.
    pub fn allow(&self, user_id: u32) -> bool {
        let mut recent = self.recent.lock().unwrap();
        let now = Instant::now();
        let hour = Duration::from_secs(3600);
        recent.retain(|_, times| {
            times.retain(|t| now.duration_since(*t) < hour);
            !times.is_empty()
        });
        let times = recent.entry(user_id).or_default();
        if times.len() >= self.max_per_hour {
            return false;
        }
        times.push(now);
        true
    }

    pub async fn send(&self, report: &Report) -> anyhow::Result<()> {
        let (Some(transport), Some(from)) = (&self.transport, &self.from) else {
            return Err(anyhow!("error reports are not configured"));
        };
        let lang = crate::i18n::default_language();
        let t = |key: &str| crate::i18n::t_in(&lang, &format!("report.{key}"));

        let subject = t("mail_subject")
            .replace("{site}", &self.site_title)
            .replace("{title}", &report.title);
        let mut body = String::new();
        let intro = if report.note_path.is_some() { "mail_intro" } else { "mail_intro_page" };
        body.push_str(&t(intro).replace("{user}", &report.username));
        body.push_str("\n\n");
        let mut line = |label: &str, value: &str| {
            body.push_str(&format!("{}: {}\n", t(label), value));
        };
        match &report.note_path {
            Some(path) => line("mail_note", &format!("{} ({path})", report.title)),
            None => line("mail_page", &report.title),
        }
        line("mail_url", &report.url);
        line("mail_kind", &t(&format!("kind_{}", report.kind)));
        line("mail_language", &crate::i18n::language_name(&report.language));
        line("mail_user", &report.username);
        if !report.user_agent.is_empty() {
            line("mail_browser", &report.user_agent);
        }
        if let Some(c) = &report.contact {
            line("mail_contact", &c.to_string());
        }
        if !report.quote.is_empty() {
            body.push_str(&format!("\n{}:\n", t("mail_quote")));
            for l in report.quote.lines() {
                body.push_str(&format!("> {l}\n"));
            }
        }
        body.push_str(&format!("\n{}:\n{}\n", t("mail_message"), report.message));

        let mut msg = Message::builder().from(from.clone()).subject(subject);
        for to in &self.to {
            msg = msg.to(to.clone());
        }
        if let Some(c) = &report.contact {
            msg = msg.reply_to(c.clone());
        }
        let msg = msg.header(ContentType::TEXT_PLAIN).body(body)?;
        transport.send(msg).await.context("sending the report mail failed")?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rate_limit_per_user() {
        let r = Reporter {
            transport: None,
            from: None,
            to: Vec::new(),
            site_title: String::new(),
            max_per_hour: 2,
            recent: Mutex::new(HashMap::new()),
        };
        assert!(r.allow(1) && r.allow(1));
        assert!(!r.allow(1), "third report within the hour is refused");
        assert!(r.allow(2), "limits are per user");
    }
}
