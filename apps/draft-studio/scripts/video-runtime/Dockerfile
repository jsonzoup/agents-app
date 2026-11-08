ARG PYTHON_IMAGE=python:3.12-slim-bookworm
FROM ${PYTHON_IMAGE}
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=3 update && apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
    ffmpeg xvfb xauth libgl1 libegl1 libgl1-mesa-dri libglib2.0-0 \
    libpango1.0-dev pkg-config build-essential fonts-noto-cjk \
    && pip install --no-cache-dir manimgl==1.7.2 'setuptools<81' \
    && apt-get purge -y build-essential && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*
RUN mv /usr/local/bin/manimgl /usr/local/bin/manimgl-real
COPY manimgl /usr/local/bin/manimgl
COPY ffmpeg /usr/local/bin/ffmpeg
RUN chmod 755 /usr/local/bin/manimgl /usr/local/bin/ffmpeg
ENV LIBGL_ALWAYS_SOFTWARE=1
WORKDIR /work
ENTRYPOINT ["manimgl"]
