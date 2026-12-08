# Local memory component

The project-owner-provided local memory engine is built on Mem0 OSS and local
Qdrant. Runweft retains extraction, organization, review, retrieval and
logical-forgetting logic, with host-only model configuration and an ephemeral
localhost adapter. Real provider keys and original encrypted model configuration
are not distributed.

Runtime artifacts and platform wheel versions are identified by the neighboring
hash locks. Third-party runtime packages retain their own license files and
installed dist-info notices. See ../../THIRD_PARTY_NOTICES.md for the project and
dependency license boundaries. Native archives are not checked into Git.
