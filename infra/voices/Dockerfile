FROM alpine:3.23
RUN apk add --no-cache bash ca-certificates curl tar bzip2
COPY infra/download-voices.sh /usr/local/bin/download-voices
ENV VOICES_DIR=/voices
ENTRYPOINT ["bash", "/usr/local/bin/download-voices"]
