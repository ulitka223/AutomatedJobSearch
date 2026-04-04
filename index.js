require('dotenv').config()
const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const cron = require('node-cron');

const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN.trim();
const CHAT_ID = process.env.CHAT_ID.trim();
const STATE_FILE = './seen_jobs.json';
const SITES_FILE = './sites.json';
const API_URL = "https://api.capybara.lmc.cz/api/graphql/widget";

const DEFAULT_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
};

const GRAPHQL_QUERY = `query LISTING_QUERY(
    $widgetId: ID!, $referer: String, $version: String, $pageReferer: String, $page: Int, $gaId: String, $lmcVisitorId: String, $filters: [JobAdFilter!]!, $useExampleData: Boolean!, $host: String, $isNotLoggableToSessionLog: Boolean, $cookieConsent: [String], $matejId: String, $rps: Int
  ) {
    widget(id: $widgetId, referer: $referer, pageReferer: $pageReferer, version: $version, lmcVisitorId: $lmcVisitorId, gaId: $gaId, useExampleData: $useExampleData, host: $host, isNotLoggableToSessionLog: $isNotLoggableToSessionLog, cookieConsent: $cookieConsent, matejId: $matejId) {
      jobAdList(page: $page, filters: $filters, rps: $rps, isNotLoggableToSessionLog: $isNotLoggableToSessionLog) {
        groupedJobAds {
          ...jobAdGroup
          groups { ...jobAdGroup }
        }
      }
    }
  }
  fragment jobAdGroup on JobAdGroup {
    groupId
    jobAds { id, title, employer { companyName } }
  }`;


async function sendTelegramMessage(text) {
    const url = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
    try {
        await axios.post(url, { chat_id: CHAT_ID, text: text, parse_mode: 'HTML', disable_web_page_preview: true });
    } catch (error) {
        console.error('Error sending Telegram message:', error.message);
    }
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));


async function checkAllSites() {
    console.log(`\n[${new Date().toLocaleString()}] Starting daily job check...`);
    
    const sites = JSON.parse(fs.readFileSync(SITES_FILE, 'utf8'));
    let seenJobs = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : [];
    let newJobsFound = false;

    for (const [bankName, config] of Object.entries(sites)) {
        console.log(`Checking ${bankName} (Method: ${config.type})...`);

        try {
            if (config.type === 'html') {
                const { data } = await axios.get(config.url, { headers: DEFAULT_HEADERS });
                const $ = cheerio.load(data);
                const selector = '.' + config.cssClass.trim().split(/\s+/).join('.');
                let jobsFoundCount = 0;

                $(selector).each((index, element) => {
                    let href = $(element).attr('href') || $(element).find('a').attr('href');
                    
                    if (href) {
                        jobsFoundCount++;
                        
                        const urlObject = new URL(href, config.url);
                        
                        urlObject.search = ''; 
                        
                        const cleanAbsoluteUrl = urlObject.href; 
                        
                        if (!seenJobs.includes(cleanAbsoluteUrl)) {
                            console.log(`    🚀 New job found at ${bankName}`);
                            
                            const message = `🏢 <b>New Opening at ${bankName}</b>\n\n` +
                                            `<a href="${cleanAbsoluteUrl}">Click here to view</a>`;
                            
                            sendTelegramMessage(message);
                            seenJobs.push(cleanAbsoluteUrl);
                            newJobsFound = true;
                        }
                    }
                });
                console.log(` -> Found ${jobsFoundCount} active listings.`);
            }
            
            else if (config.type === 'graphql') {
                const queryVariables = {
                    "version": "profi-3.23", "referer": config.url, "pageReferer": config.url, "gaId": "", "lmcVisitorId": "", "host": config.host, "cookieConsent": ["necessary"], "matejId": "", "widgetId": config.widgetId, "page": 1, "useExampleData": false, "isNotLoggableToSessionLog": false, "filters": config.filters
                };

                const response = await axios.post(API_URL, {
                    query: GRAPHQL_QUERY,
                    variables: queryVariables
                }, {
                    headers: { 'content-type': 'application/json', 'x-api-key': config.apiKey, 'Referer': config.url, ...DEFAULT_HEADERS }
                });

                const groupedAds = response.data.data.widget.jobAdList.groupedJobAds;
                let allJobs = [];
                
                if (groupedAds && groupedAds.jobAds && groupedAds.jobAds.length > 0) {
                    allJobs = groupedAds.jobAds;
                }

                console.log(` -> Found ${allJobs.length} active listings.`);

                for (const job of allJobs) {
                    const jobUrl = `https://${config.host}/detail-pozice?id=${job.id}`;

                    if (!seenJobs.includes(jobUrl)) {
                        console.log(`    🚀 New job: ${job.title}`);
                        
                        const message = `🏢 <b>New Opening at ${bankName}</b>\n\n` +
                                        `💼 <b>${job.title}</b>\n` +
                                        `<a href="${jobUrl}">Click here to view</a>`;
                        
                        await sendTelegramMessage(message);
                        seenJobs.push(jobUrl);
                        newJobsFound = true;
                    }
                }
            }
			else if (config.type === 'rest') {
                const { data } = await axios.get(config.url, { headers: DEFAULT_HEADERS });
                let allJobs = data.member || [];
                
                console.log(` -> Found ${allJobs.length} active listings.`);

                for (const job of allJobs) {
                    let jobUrl = "";

                    if (job.links && job.links.length > 0) {
						console.log("\x1b[34m YA SLEPOY \x1b[0m")
                        jobUrl = job.links[0].url;
                    } 
                    else {
                        const rawTitle = job.title.cs || job.title.en || 'job';
                        
                        const slug = rawTitle
                            .toLowerCase()
                            .normalize("NFD")
                            .replace(/[\u0300-\u036f]/g, "")
                            .replace(/[^a-z0-9]+/g, '-')
                            .replace(/(^-|-$)+/g, ''); 

                        jobUrl = `https://${config.host}/nabidka/${job.displayId}/${slug}`;
                    }

                    const jobTitle = job.title.en || job.title.cs || 'New Job';

                    if (!seenJobs.includes(jobUrl)) {
                        console.log(`    🚀 New job: ${jobTitle}`);
                        
                        const message = `🏢 <b>New Opening at ${bankName}</b>\n\n` +
                                        `💼 <b>${jobTitle}</b>\n` +
                                        `<a href="${jobUrl}">Click here to view</a>`;
                        
                        await sendTelegramMessage(message);
                        seenJobs.push(jobUrl);
                        newJobsFound = true;
                    }
                }
            }
            await sleep(2000);

        } catch (error) {
            console.error(` ❌ Failed to fetch ${bankName}:`, error.message);
        }
    }

    if (newJobsFound) {
        fs.writeFileSync(STATE_FILE, JSON.stringify(seenJobs, null, 2));
        console.log('Update complete: Memory saved.');
    } else {
        console.log('Update complete: No new jobs today.');
    }
}

checkAllSites();